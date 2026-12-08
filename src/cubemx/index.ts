/** Mini-CubeMX 导出（模块 05）。 */
export { checkConflicts, PinRequest, ConflictReport, checkConflictsRules, runConflictRules, DEFAULT_CONFLICT_RULES, ConflictRule, RuleResult, Finding, Severity, afioRemapRule } from "./conflictCheck";
export { generateInitCode, GenerateCodeResult } from "./codeGen";
export { F103C8T6_PINS, DEFAULT_CLOCK_TREE, ClockTreeConfig, PinInfo, SOURCE, PROTECTED_PINS, isProtectedPin } from "./chipMeta";
export { extractUserCodeRegions, extractTemplateRegion, isUserCodeLine, UserCodeRegion } from "./userCode";
