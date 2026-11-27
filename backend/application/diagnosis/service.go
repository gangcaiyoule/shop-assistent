package diagnosis

import (
	"context"
	"errors"
	"time"

	"shop-assistent/backend/domain/operation"
)

type Repository interface {
	Scenarios(context.Context) ([]operation.Scenario, error)
	Sales(context.Context, Query) ([]operation.Sale, error)
	Promotions(context.Context, Query) ([]operation.Promotion, error)
	Inventory(context.Context, Query) ([]operation.Inventory, error)
	Context(context.Context, Query) ([]operation.Context, error)
	Period(context.Context, Query) (operation.Period, error)
	SetStockoutCorrection(context.Context, string, bool) error
}

type Query struct {
	ScenarioID string `json:"scenario_id"`
	Product    string `json:"product"`
	StartDate  string `json:"start_date"`
	EndDate    string `json:"end_date"`
}

type CompareQuery struct {
	ScenarioID    string `json:"scenario_id"`
	Product       string `json:"product"`
	BaselineStart string `json:"baseline_start"`
	BaselineEnd   string `json:"baseline_end"`
	CurrentStart  string `json:"current_start"`
	CurrentEnd    string `json:"current_end"`
}

type Service struct{ repo Repository }

func New(repo Repository) *Service { return &Service{repo: repo} }

func (s *Service) Scenarios(ctx context.Context) ([]operation.Scenario, error) {
	return s.repo.Scenarios(ctx)
}

func ValidateQuery(q Query) error {
	if q.ScenarioID == "" || q.Product == "" {
		return errors.New("scenario_id 和 product 不能为空")
	}
	start, err := time.Parse("2006-01-02", q.StartDate)
	if err != nil {
		return errors.New("start_date 格式应为 YYYY-MM-DD")
	}
	end, err := time.Parse("2006-01-02", q.EndDate)
	if err != nil {
		return errors.New("end_date 格式应为 YYYY-MM-DD")
	}
	if end.Before(start) || end.Sub(start) > 60*24*time.Hour {
		return errors.New("日期范围无效或超过 60 天")
	}
	return nil
}

func (s *Service) Sales(ctx context.Context, q Query) ([]operation.Sale, error) {
	if err := ValidateQuery(q); err != nil {
		return nil, err
	}
	return s.repo.Sales(ctx, q)
}
func (s *Service) Promotions(ctx context.Context, q Query) ([]operation.Promotion, error) {
	if err := ValidateQuery(q); err != nil {
		return nil, err
	}
	return s.repo.Promotions(ctx, q)
}
func (s *Service) Inventory(ctx context.Context, q Query) ([]operation.Inventory, error) {
	if err := ValidateQuery(q); err != nil {
		return nil, err
	}
	return s.repo.Inventory(ctx, q)
}
func (s *Service) Context(ctx context.Context, q Query) ([]operation.Context, error) {
	if err := ValidateQuery(q); err != nil {
		return nil, err
	}
	return s.repo.Context(ctx, q)
}
func (s *Service) Compare(ctx context.Context, q CompareQuery) (operation.Comparison, error) {
	base := Query{q.ScenarioID, q.Product, q.BaselineStart, q.BaselineEnd}
	current := Query{q.ScenarioID, q.Product, q.CurrentStart, q.CurrentEnd}
	if err := ValidateQuery(base); err != nil {
		return operation.Comparison{}, err
	}
	if err := ValidateQuery(current); err != nil {
		return operation.Comparison{}, err
	}
	b, err := s.repo.Period(ctx, base)
	if err != nil {
		return operation.Comparison{}, err
	}
	c, err := s.repo.Period(ctx, current)
	if err != nil {
		return operation.Comparison{}, err
	}
	return operation.Compare(q.Product, b, c), nil
}
func (s *Service) SetStockoutCorrection(ctx context.Context, scenarioID string, enabled bool) error {
	if scenarioID != "promo" {
		return errors.New("仅促销场景支持演示数据修正")
	}
	return s.repo.SetStockoutCorrection(ctx, scenarioID, enabled)
}

func (s *Service) StockoutCorrection(ctx context.Context, scenarioID string) (bool, error) {
	if scenarioID != "promo" {
		return false, errors.New("仅促销场景支持演示数据修正")
	}
	records, err := s.Inventory(ctx, Query{
		ScenarioID: scenarioID, Product: "冰拿铁", StartDate: "2026-11-20", EndDate: "2026-11-26",
	})
	if err != nil || len(records) != 7 {
		return false, err
	}
	for _, record := range records {
		if record.StockoutHours != 3 {
			return false, nil
		}
	}
	return true, nil
}
