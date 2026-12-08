/**
 * 烧录控制器（模块 03，威胁 T4，总计划 §4.3）。
 * 强制流程：探测设备 → 校验镜像 → 用户确认 → program → verifyReadback → 报告。
 * single-flight 锁防并发烧录；确认必须显式（webview/命令/MCP 三入口一致）。
 */
import { vibeError } from "../core/errors";
import { validateImage, ImageMeta, identifyChip } from "./deviceProbe";

/** OpenOCD 烧录后端接口（进程级；测试注入 mock）。 */
export interface FlashDriver {
  /** 读取调试器芯片 IDCODE。 */
  readIdcode(): Promise<number>;
  /** 编程镜像到 targetAddress。 */
  program(meta: ImageMeta): Promise<void>;
  /** 回读并比对（返回一致与否）。 */
  verifyReadback(meta: ImageMeta): Promise<boolean>;
}

/** 镜像文件核验（防调用方伪造 size/sha256）。测试可注入。 */
export interface ImageVerifier {
  verify(filePath: string): Promise<{ size: number; sha256: string }>;
}

export interface FlashConfirmContext {
  /** 展示给用户的确认内容（文件、大小、地址、芯片）。 */
  summary: string;
  /** 用户确认回调：true 才继续 program；false 取消。 */
  confirm(): Promise<boolean>;
}

export interface FlashOutcome {
  ok: boolean;
  message: string;
  verified: boolean;
  correlationId: string;
}

/**
 * 芯片 Flash 容量表（复核 #3：表驱动；只收录**真实硬件验证过**的型号，
 * 未验证型号一律拒绝——诚实边界，不凭系列名推断容量）。
 */
export const CHIP_FLASH_TABLE: Record<string, number> = {
  STM32F103C8T6: 64 * 1024,
};

/** 烧录执行器：流程编排 + 锁；硬件动作委托给 driver。 */
export class FlashController {
  private flashing = false;

  constructor(
    private readonly driver: FlashDriver,
    private readonly confirmed: FlashConfirmContext,
    private readonly imageVerifier?: ImageVerifier,
  ) {}

  /** 一次完整烧录流程。任何一步失败立即终止并结构化报错。 */
  async flash(meta: ImageMeta, correlationId: string): Promise<FlashOutcome> {
    if (this.flashing) {
      throw vibeError(
        "INVALID_ARGUMENT",
        "A flash operation is already in progress (single-flight lock)",
        "flash.program",
        { correlationId },
      );
    }
    this.flashing = true;
    try {
      // 1) 探测设备 → IDCODE
      const idcode = await this.driver.readIdcode();
      const chip = identifyChip(idcode);
      if (chip.chip === "unknown") {
        throw vibeError(
          "DEVICE_MISMATCH",
          `Unrecognized chip IDCODE 0x${idcode.toString(16)}`,
          "flash.probe",
          { idcode: idcode.toString(16) },
        );
      }
      const flashSize = CHIP_FLASH_TABLE[chip.chip];
      if (!flashSize) {
        // 表驱动（复核 #3）：未验证型号明确拒绝——容量不得凭系列名推断
        throw vibeError(
          "DEVICE_MISMATCH",
          `Chip '${chip.chip}' is not in the verified chip table (flash capacity requires hardware verification)`,
          "flash.probe",
          { chip: chip.chip },
        );
      }

      // 2) 镜像校验：先从磁盘核对 size/sha256（不接受调用方提供的元数据，防绕过）
      const verifiedMeta = await this.verifyImageOnDisk(meta);
      validateImage({ ...verifiedMeta, flashSize });

      // 3) 用户确认（摘要：chip/size/address/file）
      const ok = await this.confirmed.confirm();
      if (!ok) {
        return {
          ok: false,
          message: "User cancelled flash operation",
          verified: false,
          correlationId,
        };
      }

      // 4) program
      await this.driver.program(verifiedMeta);

      // 5) verifyReadback
      const verified = await this.driver.verifyReadback(verifiedMeta);

      return {
        ok: verified,
        message: verified
          ? `Flash verified: ${meta.filePath} (${meta.size} bytes) at 0x${meta.targetAddress.toString(16)} on ${chip.chip}`
          : "Flash readback mismatch",
        verified,
        correlationId,
      };
    } finally {
      this.flashing = false;
    }
  }

  get busy(): boolean {
    return this.flashing;
  }

  /** 从磁盘核验镜像 size/sha256；未注入 verifier 时 fail-closed（拒绝信任调用方元数据）。 */
  private async verifyImageOnDisk(meta: ImageMeta): Promise<ImageMeta> {
    if (!this.imageVerifier) {
      throw vibeError(
        "INVALID_ARGUMENT",
        "Image metadata unverified: no ImageVerifier wired (refusing caller-supplied size/sha256)",
        "flash.validate",
        { filePath: meta.filePath },
      );
    }
    const actual = await this.imageVerifier.verify(meta.filePath);
    return { ...meta, size: actual.size, sha256: actual.sha256 };
  }
}

/** 磁盘镜像核验器：读文件 + SHA-256（工作区根为基准的绝对路径由调用方解析）。workspaceRoot 可选：提供时在 verify 内强制路径边界（审计修复）。 */
export function createDiskImageVerifier(
  resolvePath: (filePath: string) => string,
  workspaceRoot?: string,
): ImageVerifier {
  return {
    async verify(filePath: string) {
      const fs = await import("node:fs");
      const { createHash } = await import("node:crypto");
      const abs = resolvePath(filePath);
      // 审计（路径边界）：仅 path.resolve 不足——"../../evil.bin" 解析到工作区外。
      // 提供 workspaceRoot 时 verify 内强制边界（realpath 边界，与扩展其余边界一致）：
      // 工作区为唯一允许的根，../ 与 symlink 逃逸均被拒。
      if (workspaceRoot) {
        const { isPathAllowed } = await import("../security/pathBoundary");
        if (!(await isPathAllowed(workspaceRoot, abs))) {
          throw vibeError(
            "INVALID_ARGUMENT",
            `Image path '${filePath}' resolves outside workspace boundary ("${workspaceRoot}")`,
            "flash.validate.imagePath",
            { filePath, resolved: abs, workspaceRoot },
          );
        }
      }
      const buf = await fs.promises.readFile(abs);
      return { size: buf.length, sha256: createHash("sha256").update(buf).digest("hex") };
    },
  };
}

/** 命令侧确认上下文构造（webview/MCP 复用）。 */
export function buildFlashSummary(
  meta: ImageMeta,
  chip: string,
): string {
  const kb = Math.round(meta.size / 1024);
  return `Flash ${meta.filePath} on ${chip}: ${meta.size} bytes (${kb} KB) at 0x${meta.targetAddress.toString(16)}`;
}
