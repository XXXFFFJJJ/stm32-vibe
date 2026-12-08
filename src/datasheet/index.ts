/** 数据手册驱动生成管线（模块 08）。 */
export { validateRegister, RegisterInfo, RegisterField, PeripheralRegisters } from "./registerSchema";
export { generateHeader, generateSource, driverStats, GeneratedDriver, chunkDatasheet, buildDatasheetPrompt, DatasheetChunk } from "./driverGen";
export { validateRegisterEnhanced, isCleanRegister, ValidFinding } from "./registerSchema";
export { parseDatasheetPdf, ParsedSection, ParseResult } from "./pdfParser";
