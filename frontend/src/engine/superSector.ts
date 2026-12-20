/**
 * v3.4 超級產業（Super-Sector）分組對照表（與後端 `pipeline/calculators/super_sector.py` 同源一致）：
 * 當單一 TWSE/TPEx 產業樣本數不足 8 檔時，優先退回經濟屬性相近之超級產業常模
 * （例如食品／觀光／百貨／生技 → CONSUMER_HEALTH 民生消費醫療），
 * 避免傳產／內需小產業直接落入全市場池與 IC 設計股比較 ROIC 與營收增速。
 */

export type SuperSectorCode =
  | 'SEMI'
  | 'TECH_HW'
  | 'TECH_SW'
  | 'MATERIALS'
  | 'INDUSTRIALS'
  | 'CONSUMER_HEALTH'
  | 'FINANCIAL'
  | 'OTHER';

export const SUPER_SECTOR_MAP: Readonly<Record<string, SuperSectorCode>> = {
  // 半導體（獨立）
  半導體業: 'SEMI',
  // 電子硬體供應鏈
  電子零組件業: 'TECH_HW',
  電腦及週邊設備業: 'TECH_HW',
  光電業: 'TECH_HW',
  通信網路業: 'TECH_HW',
  其他電子業: 'TECH_HW',
  電子通路業: 'TECH_HW',
  電子工業: 'TECH_HW',
  其他電子類: 'TECH_HW',
  // 軟體／數位服務
  資訊服務業: 'TECH_SW',
  數位雲端: 'TECH_SW',
  電子商務: 'TECH_SW',
  // 原物料與基礎材料
  化學工業: 'MATERIALS',
  塑膠工業: 'MATERIALS',
  紡織纖維: 'MATERIALS',
  鋼鐵工業: 'MATERIALS',
  水泥工業: 'MATERIALS',
  玻璃陶瓷: 'MATERIALS',
  造紙工業: 'MATERIALS',
  橡膠工業: 'MATERIALS',
  油電燃氣業: 'MATERIALS',
  // 工業製造／運輸／營建
  電機機械: 'INDUSTRIALS',
  電器電纜: 'INDUSTRIALS',
  汽車工業: 'INDUSTRIALS',
  綠能環保: 'INDUSTRIALS',
  航運業: 'INDUSTRIALS',
  建材營造業: 'INDUSTRIALS',
  建材營造: 'INDUSTRIALS',
  其他業: 'INDUSTRIALS',
  其他: 'INDUSTRIALS',
  // 民生消費與醫療（防禦內需型）
  食品工業: 'CONSUMER_HEALTH',
  運動休閒: 'CONSUMER_HEALTH',
  觀光餐旅: 'CONSUMER_HEALTH',
  觀光事業: 'CONSUMER_HEALTH',
  貿易百貨業: 'CONSUMER_HEALTH',
  貿易百貨: 'CONSUMER_HEALTH',
  居家生活: 'CONSUMER_HEALTH',
  生技醫療業: 'CONSUMER_HEALTH',
  化學生技醫療: 'CONSUMER_HEALTH',
  文化創意業: 'CONSUMER_HEALTH',
  農業科技業: 'CONSUMER_HEALTH',
  // 金融
  金融保險業: 'FINANCIAL',
  金融保險: 'FINANCIAL',
};

export function resolveSuperSector(sector: string | null | undefined): SuperSectorCode {
  if (!sector) return 'OTHER';
  return SUPER_SECTOR_MAP[sector.trim()] ?? 'OTHER';
}
