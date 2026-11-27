package operation

type Scenario struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
}

type Sale struct {
	Date     string `json:"date"`
	Product  string `json:"product"`
	TimeSlot string `json:"time_slot"`
	Units    int    `json:"units"`
	Orders   int    `json:"orders"`
	Revenue  int    `json:"revenue"`
}

type Promotion struct {
	Date       string `json:"date"`
	Product    string `json:"product"`
	Active     bool   `json:"active"`
	DiscountPc int    `json:"discount_percent"`
}

type Inventory struct {
	Date          string `json:"date"`
	Product       string `json:"product"`
	StockoutHours int    `json:"stockout_hours"`
}

type Context struct {
	Date       string `json:"date"`
	City       string `json:"city"`
	RainMM     int    `json:"rain_mm"`
	Event      string `json:"event,omitempty"`
	SourceType string `json:"source_type"`
}

type Period struct {
	Start   string `json:"start"`
	End     string `json:"end"`
	Units   int    `json:"units"`
	Orders  int    `json:"orders"`
	Revenue int    `json:"revenue"`
	Days    int    `json:"days"`
}

type Comparison struct {
	Product        string  `json:"product"`
	Baseline       Period  `json:"baseline"`
	Current        Period  `json:"current"`
	UnitChange     int     `json:"unit_change"`
	UnitChangePct  float64 `json:"unit_change_percent"`
	EnoughData     bool    `json:"enough_data"`
	Interpretation string  `json:"interpretation"`
}

func Compare(product string, baseline, current Period) Comparison {
	result := Comparison{Product: product, Baseline: baseline, Current: current, UnitChange: current.Units - baseline.Units}
	result.EnoughData = baseline.Days == 7 && current.Days == 7 && baseline.Units > 0
	if !result.EnoughData {
		result.Interpretation = "对比周期数据不足，不能计算可靠的变化率"
		return result
	}
	result.UnitChangePct = float64(result.UnitChange) / float64(baseline.Units) * 100
	result.Interpretation = "两个完整的七日周期按相同星期分布比较"
	return result
}
