"""
v3.4 超級產業（Super-Sector）分組：
當單一 TWSE 產業別樣本數不足（< 8 檔）時，不再直接退回「全市場池」與 IC 設計股比較，
而是先退回經濟屬性相近之超級產業（例如食品／觀光／百貨／生技 → 民生消費醫療），
超級產業仍不足 8 檔時才退回全市場池。前端 `frontend/src/engine/superSector.ts` 需保持同一對照表。
"""

from __future__ import annotations

SUPER_SECTOR_MAP: dict[str, str] = {
    # 半導體（獨立）
    "半導體業": "SEMI",
    # 電子硬體供應鏈
    "電子零組件業": "TECH_HW",
    "電腦及週邊設備業": "TECH_HW",
    "光電業": "TECH_HW",
    "通信網路業": "TECH_HW",
    "其他電子業": "TECH_HW",
    "電子通路業": "TECH_HW",
    # 軟體／數位服務
    "資訊服務業": "TECH_SW",
    "數位雲端": "TECH_SW",
    "電子商務": "TECH_SW",
    # 原物料與基礎材料
    "化學工業": "MATERIALS",
    "塑膠工業": "MATERIALS",
    "紡織纖維": "MATERIALS",
    "鋼鐵工業": "MATERIALS",
    "水泥工業": "MATERIALS",
    "玻璃陶瓷": "MATERIALS",
    "造紙工業": "MATERIALS",
    "橡膠工業": "MATERIALS",
    "油電燃氣業": "MATERIALS",
    # 工業製造／運輸／營建
    "電機機械": "INDUSTRIALS",
    "電器電纜": "INDUSTRIALS",
    "汽車工業": "INDUSTRIALS",
    "綠能環保": "INDUSTRIALS",
    "航運業": "INDUSTRIALS",
    "建材營造業": "INDUSTRIALS",
    "其他業": "INDUSTRIALS",
    # 民生消費與醫療（防禦型）
    "食品工業": "CONSUMER_HEALTH",
    "運動休閒": "CONSUMER_HEALTH",
    "觀光餐旅": "CONSUMER_HEALTH",
    "觀光事業": "CONSUMER_HEALTH",
    "貿易百貨業": "CONSUMER_HEALTH",
    "居家生活": "CONSUMER_HEALTH",
    "生技醫療業": "CONSUMER_HEALTH",
    "文化創意業": "CONSUMER_HEALTH",
    "農業科技業": "CONSUMER_HEALTH",
    # 金融
    "金融保險業": "FINANCIAL",
    # FinMind TaiwanStockInfo 舊式產業別別名（歷史快取 info_rows 使用）
    "電子工業": "TECH_HW",
    "其他電子類": "TECH_HW",
    "金融保險": "FINANCIAL",
    "建材營造": "INDUSTRIALS",
    "其他": "INDUSTRIALS",
    "化學生技醫療": "CONSUMER_HEALTH",
    "貿易百貨": "CONSUMER_HEALTH",
}


def resolve_super_sector(sector: str | None) -> str:
    """回傳超級產業代碼；未知產業回傳 'OTHER'（將直接退回全市場池）。"""
    if not sector:
        return "OTHER"
    return SUPER_SECTOR_MAP.get(str(sector).strip(), "OTHER")
