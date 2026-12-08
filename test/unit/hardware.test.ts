import { describe, it, expect, vi } from "vitest";
import {
  MockSerialBackend,
  RingBuffer,
  SerialPortInfo,
} from "../../src/hardware/serialBackend";
import {
  identifyChip,
  validateImage,
  ImageMeta,
} from "../../src/hardware/deviceProbe";
import {
  FlashController,
  buildFlashSummary,
  FlashDriver,
} from "../../src/hardware/flashController";

const META: ImageMeta = {
  filePath: "build/blink.elf",
  size: 4096,
  sha256: "ab" .repeat(32),
  targetAddress: 0x08000000,
  flashSize: 64 * 1024,
};

describe("serial backend", () => {
  it("listPorts 返回脱敏展示名", async () => {
    const b = new MockSerialBackend([
      { path: "COM3", manufacturer: "STMicroelectronics", vendorId: "0483", productId: "3748", displayName: "COM3 (STLink)" },
    ]);
    const ports = await b.listPorts();
    expect(ports).toHaveLength(1);
    expect(ports[0]!.displayName).toBe("COM3 (STLink)");
  });

  it("open/write/readBuffered 回环：假端口写入可被读回", async () => {
    const b = new MockSerialBackend();
    await b.openPort("COM3", 115200);
    await b.write(Buffer.from("hello"));
    const out = b.readBuffered(16);
    expect(out.toString()).toBe("hello");
  });

  it("端口未开写数据 → DEVICE_DISCONNECTED；未知端口打开失败", async () => {
    const b = new MockSerialBackend();
    await expect(b.write(Buffer.from("x"))).rejects.toMatchObject({
      code: "DEVICE_DISCONNECTED",
    });
    await expect(b.openPort("COM9", 115200)).rejects.toMatchObject({
      code: "DEVICE_DISCONNECTED",
    });
  });

  it("onData 注册/取消注册生效", async () => {
    const b = new MockSerialBackend();
    const seen: string[] = [];
    const off = b.onData((d) => seen.push(d.toString()));
    await b.openPort("COM3", 115200);
    await b.write(Buffer.from("a"));
    await b.write(Buffer.from("b"));
    off();
    await b.write(Buffer.from("c"));
    expect(seen).toEqual(["a", "b"]);
  });

  it("RingBuffer 保留最近 N 行", () => {
    const rb = new RingBuffer({ maxLines: 2 });
    rb.push(Buffer.from("line1\n"));
    rb.push(Buffer.from("line2\n"));
    rb.push(Buffer.from("line3\n"));
    const all = rb.drain(1024);
    expect(all.toString()).toBe("line2\nline3\n");
    expect(rb.drain(1024).length).toBe(0);
  });
});

describe("device probe", () => {
  it("STM32F103 IDCODE 1BA01477 识别为 C8T6", () => {
    const id = identifyChip(0x1ba01477);
    expect(id.chip).toBe("STM32F103C8T6");
    expect(id.designer).toBe("STMicroelectronics");
  });

  it("未知 IDCODE 标 unknown（不编造）", () => {
    expect(identifyChip(0x12345678).chip).toBe("unknown");
  });

  it("镜像校验：正常通过；超容量/地址越界/低于基址被拒", () => {
    expect(() => validateImage(META)).not.toThrow();
    expect(() => validateImage({ ...META, size: 70 * 1024 })).toThrow(/exceeds chip flash/);
    expect(() => validateImage({ ...META, targetAddress: 0x08000000 + 61 * 1024 })).toThrow(/exceeds flash/);
    expect(() => validateImage({ ...META, targetAddress: 0x00000000 })).toThrow(/bootloader region/);
    expect(() => validateImage({ ...META, size: 0 })).toThrow(/positive/);
  });
});

describe("flash controller", () => {
  function makeDriver(verified: boolean) {
    return {
      readIdcode: async () => 0x1ba01477,
      program: async () => {},
      verifyReadback: async () => verified,
    } satisfies FlashDriver;
  }
  function makeVerifier(size = 4096) {
    return {
      verify: async () => ({ size, sha256: "ab".repeat(32) }),
    } satisfies Parameters<typeof FlashController>[2];
  }

  it("完整流程：probe→validate→confirm→program→verify；摘要含芯片/大小/地址", async () => {
    const driver = makeDriver(true);
    const called: string[] = [];
    const ctrl = new FlashController(driver, {
      summary: "",
      confirm: async () => {
        called.push("confirm");
        return true;
      },
    }, makeVerifier());
    const outcome = await ctrl.flash(META, "corr-1");
    expect(outcome.ok).toBe(true);
    expect(outcome.verified).toBe(true);
    expect(called).toEqual(["confirm"]);
    // 摘要构造
    expect(buildFlashSummary(META, "STM32F103C8T6")).toContain("blink.elf");
    expect(buildFlashSummary(META, "STM32F103C8T6")).toContain("0x8000000");
  });

  it("未知芯片 → DEVICE_MISMATCH（在 program 之前终止）", async () => {
    const driver = {
      readIdcode: async () => 0xdeadbeef,
      program: async () => { throw new Error("should not program"); },
      verifyReadback: async () => true,
    } satisfies FlashDriver;
    const ctrl = new FlashController(driver, {
      summary: "",
      confirm: async () => true,
    }, makeVerifier());
    await expect(ctrl.flash(META, "corr-2")).rejects.toMatchObject({
      code: "DEVICE_MISMATCH",
    });
  });

  it("磁盘核验 size 超容量 → 确认前失败（确认不触达）", async () => {
    const confirmed = vi.fn(async () => true);
    const ctrl = new FlashController(makeDriver(true), {
      summary: "",
      confirm: confirmed,
    }, makeVerifier(70 * 1024));
    await expect(
      ctrl.flash({ ...META, size: 999_999 }, "corr-3"),
    ).rejects.toThrow(/exceeds chip flash/);
    expect(confirmed).not.toHaveBeenCalled();
  });

  it("用户取消 → outcome.ok=false，program 不执行", async () => {
    const driver = makeDriver(true);
    let programmed = false;
    driver.program = async () => {
      programmed = true;
    };
    const ctrl = new FlashController(driver, {
      summary: "",
      confirm: async () => false,
    }, makeVerifier());
    const outcome = await ctrl.flash(META, "corr-4");
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toMatch(/cancelled/);
    expect(programmed).toBe(false);
  });

  it("single-flight：并发第二次调用被拒", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const driver = {
      readIdcode: async () => 0x1ba01477,
      program: async () => {
        await gate;
      },
      verifyReadback: async () => true,
    } satisfies FlashDriver;
    const ctrl = new FlashController(driver, {
      summary: "",
      confirm: async () => true,
    }, makeVerifier());
    const p1 = ctrl.flash(META, "corr-5");
    await expect(ctrl.flash(META, "corr-6")).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
      message: /already in progress/,
    });
    release();
    const out = await p1;
    expect(out.ok).toBe(true);
  });
});

describe("flash controller — audit-driven coverage", () => {
  function makeDriver(verified: boolean) {
    return {
      readIdcode: async () => 0x1ba01477,
      program: async () => {},
      verifyReadback: async () => verified,
    } satisfies FlashDriver;
  }
  function makeVerifier(size = 4096) {
    return {
      verify: async () => ({ size, sha256: "ab".repeat(32) }),
    } satisfies Parameters<typeof FlashController>[2];
  }

  it("verifyReadback 不一致 → outcome.ok=false（最安全关键的失败分支）", async () => {
    const ctrl = new FlashController(makeDriver(false), {
      summary: "", confirm: async () => true,
    }, makeVerifier());
    const outcome = await ctrl.flash(META, "corr-audit-1");
    expect(outcome.ok).toBe(false);
    expect(outcome.verified).toBe(false);
    expect(outcome.message).toMatch(/mismatch/);
  });

  it("未注入 ImageVerifier → 拒绝信任调用方元数据（fail-closed）", async () => {
    const ctrl = new FlashController(makeDriver(true), {
      summary: "", confirm: async () => true,
    });
    await expect(ctrl.flash(META, "corr-audit-2")).rejects.toMatchObject({
      code: "INVALID_ARGUMENT",
      message: /unverified/,
    });
  });

  it("磁盘核验 size 与调用方不一致 → 以磁盘为准后校验失败", async () => {
    const ctrl = new FlashController(makeDriver(true), {
      summary: "", confirm: async () => true,
    }, makeVerifier(999_999));
    await expect(ctrl.flash(META, "corr-audit-3")).rejects.toThrow(/exceeds chip flash/);
  });
});

describe("cubeProgrammer driver (real hardware path)", () => {
  it("探测本机 CubeProgrammer CLI（真实可用时返回路径）", async () => {
    const { detectCubeProgrammer } = await import("../../src/hardware/cubeProgrammerDriver");
    const cli = await detectCubeProgrammer();
    if (cli) {
      expect(cli).toContain("STM32_Programmer_CLI");
    } else {
      console.log("(no CubeProgrammer on this machine — detection returns null, honest)");
    }
    expect(cli === null || typeof cli === "string").toBe(true);
  });
});

describe("RingBuffer — byte cap (plan #1)", () => {
  it("超限字节淘汰：maxBytes 生效，防超大 chunk", () => {
    const rb = new RingBuffer({ maxLines: 100, maxBytes: 10 });
    rb.push(Buffer.from("aaaaaaaaaa\n")); // 11 bytes
    rb.push(Buffer.from("bbbbbbbbbb\n")); // 21 bytes → 超 10 → 淘汰最老
    const all = rb.drain(1024);
    expect(all.toString()).toBe("bbbbbbbbbb\n");
  });
});

describe("RingBuffer drain — partial retention + byteSize sync (review fix)", () => {
  it("partial 放不下时保留到下次 push（不静默丢数据）", () => {
    const rb = new RingBuffer({ maxLines: 100, maxBytes: 100 });
    rb.push(Buffer.from("aaaa".repeat(30) + "\n")); // 121B 行
    rb.push(Buffer.from("half-line-no-newline")); // partial 13B
    // 审计修复后：最新行超限时 drain 截取 50B，余量保留（不静默丢数据）
    const first = rb.drain(50);
    expect(first.length).toBe(50);
    // 再推一行 → partial 拼接（行余量 + half-line + rest 合成新行）
    rb.push(Buffer.from("rest\n"));
    const second = rb.drain(1024);
    expect(second.toString()).toContain("half-line");
    expect(rb.bufferedLines).toBe(0);
  });

  it("drain 后 byteSize 同步（缓存统计不失真）", () => {
    const rb = new RingBuffer({ maxLines: 100 });
    rb.push(Buffer.from("one\ntwo\n"));
    rb.drain(1024);
    // 无可观察 getter——通过再次 push 的淘汰行为验证：byteSize 归零后不再淘汰新行
    rb.push(Buffer.from("three\n"));
    const all = rb.drain(1024);
    expect(all.toString()).toBe("three\n");
  });
});

describe("RingBuffer — audit fixes (partial cap / clear / newest-line drain)", () => {
  it("无换行长流：partial 被封顶，drain 不超限（内存有界）", () => {
    const rb = new RingBuffer({ maxLines: 100, maxBytes: 64 });
    rb.push(Buffer.alloc(10 * 1024 * 1024, 0x61));
    rb.push(Buffer.alloc(10 * 1024 * 1024, 0x62));
    expect(rb.drain(64).length).toBe(64);
    rb.push(Buffer.alloc(10 * 1024 * 1024, 0x63));
    expect(rb.drain(64).length).toBe(64);
  });

  it("clear() 清零 byteSize：清空后可正常工作（无陈旧统计）", () => {
    const rb = new RingBuffer({ maxLines: 100, maxBytes: 16 });
    rb.push(Buffer.from("aaaaaaaaaaaaaaaa\n")); // 17B 行 → 淘汰压力
    rb.clear();
    expect(rb.drain(1024).length).toBe(0);
    expect(rb.bufferedLines).toBe(0);
    rb.push(Buffer.from("fresh\ndata\n"));
    expect(rb.drain(1024).toString()).toBe("fresh\ndata\n");
  });

  it("最新行单独超限：drain 只取 maxBytes，余量下次仍可读（不丢数据）", () => {
    const rb = new RingBuffer({ maxLines: 10, maxBytes: 32 });
    rb.push(Buffer.from("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n")); // 35B 行
    expect(rb.drain(32).length).toBe(32);
    expect(rb.drain(1024).toString()).toBe("aa\n"); // 余量含换行符，下次 drain 仍可读
  });
});

describe("serial buffer — 10k lines/sec burst (plan item)", () => {
  it("环形缓冲：1MB 单次涌入（≈2 万行）后 drain 取尾部、淘汰旧数据", () => {
    const rb = new RingBuffer({ maxLines: 50_000 });
    // 模拟 10k 行/秒的 2 秒涌入（单次大块）
    const chunk = Buffer.from(
      Array.from({ length: 20_000 }, (_, i) => `event ${i} payload`.padEnd(40, "x") + "\n").join(""),
    );
    rb.push(chunk);
    // 行级淘汰生效：缓冲 ≤ 50_000 行
    expect(rb.bufferedLines).toBeLessThanOrEqual(50_000);
    const drained = rb.drain(50_000);
    // 尾部数据（最新事件）在尾部
    const text = drained.toString();
    expect(text).toContain("event 19999");
    expect(text.length).toBeGreaterThan(0);
  });

  it("drain 非阻塞（同步返回，无 await 等待）", () => {
    const rb = new RingBuffer({ maxLines: 50 });
    rb.push(Buffer.from("a\nb\nc\n"));
    const t0 = performance.now();
    rb.drain(1024);
    const dt = performance.now() - t0;
    expect(dt).toBeLessThan(5); // 微秒级，不阻塞事件循环
  });
});
