package operation

import "testing"

func TestCompareRejectsIncompletePeriod(t *testing.T) {
	got := Compare("冰拿铁", Period{Days: 7, Units: 100}, Period{Days: 6, Units: 75})
	if got.EnoughData {
		t.Fatal("incomplete current period must not produce a change rate")
	}
}

func TestCompareFullPeriods(t *testing.T) {
	got := Compare("冰拿铁", Period{Days: 7, Units: 100}, Period{Days: 7, Units: 70})
	if !got.EnoughData || got.UnitChange != -30 || got.UnitChangePct != -30 {
		t.Fatalf("unexpected comparison: %+v", got)
	}
}
