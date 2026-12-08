/**
 * serialport 真实后端（ADR-0003 第一实现）。
 * 注意：本模块必须保持"零顶层副作用"——serialport 原生模块只能
 * 在实例化时动态加载（Electron ABI 不兼容会让模块级 import 直接崩掉扩展宿主）。
 */
import { SerialPortInfo, SerialBackend, RingBuffer } from "./serialBackend";
import { vibeError } from "../core/errors";

type SerialPortLike = {
  open: (cb: (err: unknown) => void) => void;
  isOpen: boolean;
  write: (data: Buffer, cb: (err: unknown) => void) => void;
  close: (cb: () => void) => void;
  on: (event: string, cb: (data: Buffer) => void) => void;
};

export class SerialportBackend implements SerialBackend {
  private port: SerialPortLike | null = null;
  private readonly ring: RingBuffer;
  constructor(maxLines = 50_000) {
    this.ring = new RingBuffer({ maxLines });
  }
  private dataHandler?: (data: Buffer) => void;
  private errorHandler?: (err: unknown) => void;
  private listeners = new Set<(err: unknown) => void>();

  async listPorts(): Promise<SerialPortInfo[]> {
    // 惰性加载：ABI 失败在本方法内捕获（而非模块加载期）
    const { SerialPort } = await import("serialport");
    const ports = await SerialPort.list();
    return ports.map((p) => ({
      path: p.path,
      manufacturer: p.manufacturer,
      vendorId: p.vendorId,
      productId: p.productId,
      displayName: p.manufacturer ? `${p.path} (${p.manufacturer})` : p.path,
    }));
  }

  async openPort(path: string, baudRate: number): Promise<void> {
    if (this.port) {
      if (this.port.isOpen) {
        throw vibeError("INVALID_ARGUMENT", `Port ${path} already open`, "serial.open");
      }
      // 陈旧端口对象（isOpen=false）：设备已断开或上一次 close 未清引用——
      // 直接丢弃死对象再重开，否则后续 open 永远报 "already open"（审计：恢复路径缺失）
      this.port = null;
    }
    const { SerialPort } = await import("serialport");
    try {
      this.port = new SerialPort({ path, baudRate, autoOpen: false }) as unknown as SerialPortLike;
      await new Promise<void>((resolve, reject) => {
        this.port!.open((err) => (err ? reject(err) : resolve()));
      });
      this.port.on("data", (data: Buffer) => {
        this.ring.push(data);
        this.dataHandler?.(data);
      });
      this.port.on("error", (err) => {
        this.errorHandler?.(err);
        for (const l of this.listeners) l(err);
      });
      // 端口被对端/系统关闭（如拔线）→ 清引用，允许再次 open（审计：close 事件未接线）
      this.port.on("close", () => {
        if (this.port && !this.port.isOpen) this.port = null;
      });
    } catch (e) {
      this.port = null;
      throw vibeError(
        "DEVICE_DISCONNECTED",
        `Cannot open port '${path}': ${e instanceof Error ? e.message : String(e)}`,
        "serial.open",
      );
    }
  }

  async write(data: Buffer): Promise<void> {
    if (!this.port || !this.port.isOpen) {
      throw vibeError("DEVICE_DISCONNECTED", "serial port not open", "serial.write");
    }
    await new Promise<void>((resolve, reject) => {
      this.port!.write(data, (err) => (err ? reject(err) : resolve()));
    });
  }

  onData(handler: (data: Buffer) => void): () => void {
    this.dataHandler = handler;
    return () => {
      if (this.dataHandler === handler) this.dataHandler = undefined;
    };
  }

  onError(handler: (err: unknown) => void): () => void {
    this.errorHandler = handler;
    return () => {
      if (this.errorHandler === handler) this.errorHandler = undefined;
    };
  }

  onConnectionChange(cb: (err: unknown) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  readBuffered(maxBytes: number): Buffer {
    return this.ring.drain(maxBytes);
  }

  async close(): Promise<void> {
    if (this.port && this.port.isOpen) {
      await new Promise<void>((resolve) => this.port!.close(() => resolve()));
    }
    this.port = null;
  }
}
