/**
 * SerialBackend 抽象（模块 03，ADR-0003）。
 * 纯 TS 接口；Node serialport 适配器在 M0 验证 Electron ABI 后接入。
 * 第一版：不强制引入 serialport 依赖（ABI 风险），提供 Mock 实现供测试与后续开发。
 */
import { vibeError } from "../core/errors";

export interface SerialPortInfo {
  path: string;
  manufacturer?: string;
  vendorId?: string;
  productId?: string;
  /**
   * 安全展示名（脱敏）：Windows COM 端口保留完整名；其他平台按厂商+型号展示，
   * 隐藏 serial 编号等敏感字段。
   */
  displayName: string;
}

export type SerialDataHandler = (data: Buffer) => void;
export type SerialErrorHandler = (err: unknown) => void;

export interface SerialBackend {
  /** 列举可用串口（绝不返回原始敏感序列号供日志使用）。 */
  listPorts(): Promise<SerialPortInfo[]>;
  /** 打开端口；已占用/权限不足抛结构化错误。 */
  openPort(path: string, baudRate: number): Promise<void>;
  /** 写数据（L3：调用方负责授权）。 */
  write(data: Buffer): Promise<void>;
  /** 注册数据回调；返回取消注册函数。 */
  onData(handler: SerialDataHandler): () => void;
  /** 注册错误回调。 */
  onError(handler: SerialErrorHandler): () => void;
  close(): Promise<void>;
  /** 环形缓冲读取（serial_read 工具的数据源）。 */
  readBuffered(maxBytes: number): Buffer;
}

/**
 * 行级环形缓冲：按行保留最后 maxLines 行（serialBufferLines 配置语义），
 * 并按字节上限淘汰（防单个超大 chunk 绕过——采纳 OPTIMIZATION_PLAN #1 双上限）。
 */
export interface RingBufferOptions {
  maxLines?: number;
  /** 字节上限（默认 maxLines×16，与配置行数语义对齐）。 */
  maxBytes?: number;
}

export class RingBuffer {
  private lines: Buffer[] = [];
  private partial: Buffer[] = [];
  private readonly maxLines: number;
  private readonly maxBytes: number;
  private byteSize = 0;

  constructor(opts: RingBufferOptions = {}, maxLines = 50_000) {
    this.maxLines = opts.maxLines ?? maxLines;
    this.maxBytes = opts.maxBytes ?? this.maxLines * 16;
  }

  push(data: Buffer): void {
    const chunks = [...this.partial, Buffer.from(data)];
    this.partial = [];
    const text = Buffer.concat(chunks);
    // 拆行（\n）；字节计入总量
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === 0x0a) {
        const line = text.subarray(start, i + 1);
        this.lines.push(Buffer.from(line));
        this.byteSize += line.length;
        start = i + 1;
      }
    }
    if (start < text.length) {
      const rest = Buffer.from(text.subarray(start));
      this.partial = [rest]; // 半行暂存
      this.byteSize += rest.length;
      // partial 自身也封顶（审计修复：无换行长流曾使 partial 无限增长）
      if (rest.length > this.maxBytes) {
        const kept = Buffer.from(rest.subarray(rest.length - this.maxBytes));
        this.byteSize -= rest.length - kept.length;
        this.partial = [kept];
      }
    }
    // 双上限淘汰：行数 + 字节（防单个超大 chunk 绕过——采纳计划 #1）
    while (
      this.lines.length > this.maxLines ||
      (this.byteSize > this.maxBytes && this.lines.length > 1)
    ) {
      const old = this.lines.shift()!;
      this.byteSize -= old.length;
    }
  }

  /** 从尾部取出最多 maxBytes 字节（调用方独占语义）。
   * byteSize 同步扣减（复核 #1）；partial 放不下时保留到下次 push（不静默丢数据）。 */
  drain(maxBytes: number): Buffer {
    let taken = 0;
    const parts: Buffer[] = [];
    for (let i = this.lines.length - 1; i >= 0 && taken < maxBytes; i--) {
      const line = this.lines[i]!;
      if (taken + line.length > maxBytes && i < this.lines.length - 1) break; // 保留超限的旧行
      if (i === this.lines.length - 1 && taken + line.length > maxBytes) {
        // 审计修复：最新行自身超限时只取前 maxBytes 字节，余量保留到 partial（不静默丢数据）
        const take = maxBytes - taken;
        parts.unshift(Buffer.from(line.subarray(0, take)));
        taken += take;
        this.byteSize -= take;
        const suffix = Buffer.from(line.subarray(take));
        if (suffix.length > 0) this.partial.unshift(suffix);
        this.lines.splice(i, 1);
        break;
      }
      parts.unshift(line);
      taken += line.length;
      this.byteSize -= line.length; // 同步扣减（复核 #1）
      this.lines.splice(i, 1);
    }
    // partial：放得下才并入；放不下保留到下次 push（防静默丢数据——复核 #1）
    if (taken < maxBytes && this.partial.length > 0) {
      const p = Buffer.concat(this.partial);
      if (taken + p.length <= maxBytes) {
        parts.unshift(p);
        taken += p.length;
        this.byteSize -= p.length;
        this.partial = [];
      }
    }
    return parts.length ? Buffer.concat(parts) : Buffer.alloc(0);
  }

  get bufferedLines(): number {
    return this.lines.length;
  }

  clear(): void {
    this.lines = [];
    this.partial = [];
    this.byteSize = 0; // 审计修复：byteSize 必须随缓冲一起清零
  }
}

/** Mock 后端：内存模拟串口（测试与无硬件开发用）。 */
export class MockSerialBackend implements SerialBackend {
  private open = false;
  private dataHandler?: SerialDataHandler;
  private errorHandler?: SerialErrorHandler;
  private readonly ring: RingBuffer;

  constructor(
    private readonly ports: SerialPortInfo[] = [
      { path: "COM3", displayName: "COM3 (mock)" },
    ],
    private readonly echo: boolean = true,
    maxLines = 50_000,
  ) {
    this.ring = new RingBuffer({ maxLines });
  }

  async listPorts(): Promise<SerialPortInfo[]> {
    return this.ports.map((p) => ({ ...p }));
  }

  async openPort(path: string, _baudRate: number): Promise<void> {
    if (this.open) {
      throw vibeError("INVALID_ARGUMENT", `Port ${path} already open`, "serial.open");
    }
    if (!this.ports.some((p) => p.path === path)) {
      throw vibeError("DEVICE_DISCONNECTED", `Port ${path} not found; available: ${this.ports.map((p) => p.path).join(", ")}`, "serial.open");
    }
    this.open = true;
  }

  async write(data: Buffer): Promise<void> {
    if (!this.open) {
      throw vibeError("DEVICE_DISCONNECTED", "serial port not open", "serial.write");
    }
    if (this.echo) {
      this.ring.push(data);
      this.dataHandler?.(data);
    }
  }

  onData(handler: SerialDataHandler): () => void {
    this.dataHandler = handler;
    return () => {
      if (this.dataHandler === handler) this.dataHandler = undefined;
    };
  }

  onError(handler: SerialErrorHandler): () => void {
    this.errorHandler = handler;
    return () => {
      if (this.errorHandler === handler) this.errorHandler = undefined;
    };
  }

  readBuffered(maxBytes: number): Buffer {
    return this.ring.drain(maxBytes);
  }

  async close(): Promise<void> {
    this.open = false;
  }
}
