/**
 * 设备识别模型（模块 03，总计划 §4.3）。
 * STM32 IDCODE：31:28=version 27:12=part number 11:4 designer 3:0 ignore。
 * 首芯片 STM32F103C8T6 的 JTAG-DP IDCODE 0x1BA01477（ST 设计号 0x020）。
 */
export interface ChipIdentity {
  /** JTAG-DP IDCODE（如 0x1BA01477）。 */
  idcode: number;
  /** 识别出的芯片名；解析失败为 unknown（不编造）。 */
  chip: string;
  /** 供应商（ST 等；来自 IDCODE 设计者位域）。 */
  designer: string;
}

/** 设计者位域（IDCODE bits 11:1）→ 供应商名；未知标 unknown。 */
const KNOWN_DESIGNERS: Record<string, string> = {
  "477": "STMicroelectronics", // 0x477: ST 在 ARM JTAG-ID 空间的常见位
};

const KNOWN: Record<string, { chip: string; designer: string }> = {
  "1ba01477": { chip: "STM32F103C8T6", designer: KNOWN_DESIGNERS["477"] ?? "unknown" },
  "16410041": { chip: "STM32F103xB (JTAG-DP-v1)", designer: KNOWN_DESIGNERS["477"] ?? "unknown" },
};

/** 由 IDCODE 识别芯片；未知编号返回 unknown（总计划：不编造型号）。 */
export function identifyChip(idcode: number): ChipIdentity {
  const hit = KNOWN[idcode.toString(16).padStart(8, "0")];
  return {
    idcode,
    chip: hit?.chip ?? "unknown",
    designer: hit?.designer ?? "unknown",
  };
}

/** 镜像元数据：烧录前校验（威胁 T4）。 */
export interface ImageMeta {
  /** 固件文件路径（必须工作区内）。 */
  filePath: string;
  /** 文件字节数。 */
  size: number;
  /** SHA-256 校验和（小写 hex）。 */
  sha256: string;
  /** 目标 Flash 起始地址（0x08000000 或 bootloader 偏移）。 */
  targetAddress: number;
  /** 目标 Flash 容量（字节；由芯片表给出）。 */
  flashSize: number;
}

/** 校验镜像：大小、地址区间、容量。全部通过才允许进入用户确认。 */
export function validateImage(meta: ImageMeta): void {
  if (!Number.isInteger(meta.targetAddress) || meta.targetAddress < 0) {
    throw invalid("targetAddress must be a non-negative integer");
  }
  if (meta.size <= 0) {
    throw invalid("image size must be positive");
  }
  if (meta.size > meta.flashSize) {
    throw invalid(
      `image ${meta.size} bytes exceeds chip flash ${meta.flashSize} bytes`,
    );
  }
  const end = meta.targetAddress + meta.size;
  const flashEnd = 0x08000000 + meta.flashSize;
  if (end > flashEnd) {
    throw invalid(
      `image range [0x${meta.targetAddress.toString(16)}, 0x${end.toString(16)}) exceeds flash [0x08000000, 0x${flashEnd.toString(16)})`,
    );
  }
  // 避免误擦 Bootloader/配置区：目标地址禁止落在预期之外的区域（默认 0x08000000 整片）
  if (meta.targetAddress < 0x08000000) {
    throw invalid(
      `target address 0x${meta.targetAddress.toString(16)} is below image base 0x08000000 (bootloader region)`,
    );
  }
}

function invalid(message: string): Error {
  return Object.assign(new Error(message), {
    code: "INVALID_ARGUMENT",
    operation: "flash.validate",
  });
}
