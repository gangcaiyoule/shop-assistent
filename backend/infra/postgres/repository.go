package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"shop-assistent/backend/application/diagnosis"
	"shop-assistent/backend/domain/operation"
)

type Repository struct{ db *pgxpool.Pool }

func Open(ctx context.Context, dsn string) (*Repository, error) {
	db, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, err
	}
	if err = db.Ping(ctx); err != nil {
		db.Close()
		return nil, err
	}
	r := &Repository{db: db}
	if err = r.initialize(ctx); err != nil {
		db.Close()
		return nil, err
	}
	return r, nil
}

func (r *Repository) Close() { r.db.Close() }

func (r *Repository) initialize(ctx context.Context) error {
	statements := []string{
		`CREATE TABLE IF NOT EXISTS scenarios (id text PRIMARY KEY, name text NOT NULL, description text NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS sales (scenario_id text NOT NULL, date date NOT NULL, product text NOT NULL, time_slot text NOT NULL, units integer NOT NULL, orders integer NOT NULL, revenue integer NOT NULL, PRIMARY KEY (scenario_id,date,product,time_slot))`,
		`CREATE TABLE IF NOT EXISTS promotions (scenario_id text NOT NULL, date date NOT NULL, product text NOT NULL, active boolean NOT NULL, discount_percent integer NOT NULL, PRIMARY KEY (scenario_id,date,product))`,
		`CREATE TABLE IF NOT EXISTS inventory (scenario_id text NOT NULL, date date NOT NULL, product text NOT NULL, stockout_hours integer NOT NULL, PRIMARY KEY (scenario_id,date,product))`,
		`CREATE TABLE IF NOT EXISTS local_context (scenario_id text NOT NULL, date date NOT NULL, city text NOT NULL, rain_mm integer NOT NULL, event text NOT NULL DEFAULT '', source_type text NOT NULL, PRIMARY KEY (scenario_id,date))`,
	}
	for _, statement := range append(statements, conversationSchema...) {
		if _, err := r.db.Exec(ctx, statement); err != nil {
			return fmt.Errorf("schema: %w", err)
		}
	}
	scenarios := []operation.Scenario{
		{"promo", "场景 A · 下午销量异常", "促销、库存与天气线索可查；原因不在界面公布。"},
		{"stock", "场景 B · 下午销量异常", "与 A 有相似销售趋势，需调查其他证据。"},
		{"mixed", "场景 C · 多项因素同时变化", "检验助手是否能保留不确定性。"},
	}
	for _, s := range scenarios {
		if _, err := r.db.Exec(ctx, `INSERT INTO scenarios(id,name,description) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, s.ID, s.Name, s.Description); err != nil {
			return err
		}
	}
	first := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 26; i++ {
		day := first.AddDate(0, 0, i)
		current := !day.Before(time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC))
		for _, scenario := range scenarios {
			rain := 0
			if scenario.ID == "mixed" && current && day.Day() >= 21 && day.Day() <= 24 {
				rain = 12
			}
			if _, err := r.db.Exec(ctx, `INSERT INTO local_context(scenario_id,date,city,rain_mm,event,source_type) VALUES($1,$2,'杭州',$3,'','模拟天气记录') ON CONFLICT DO NOTHING`, scenario.ID, day, rain); err != nil {
				return err
			}
			for _, product := range []string{"冰拿铁", "美式咖啡"} {
				active := product == "冰拿铁" && (scenario.ID == "promo" || scenario.ID == "mixed") && !current
				discount := 0
				if active {
					discount = 10
				}
				if _, err := r.db.Exec(ctx, `INSERT INTO promotions(scenario_id,date,product,active,discount_percent) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, scenario.ID, day, product, active, discount); err != nil {
					return err
				}
				stockout := 0
				if product == "冰拿铁" && scenario.ID == "stock" && current {
					stockout = 3
				}
				if _, err := r.db.Exec(ctx, `INSERT INTO inventory(scenario_id,date,product,stockout_hours) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, scenario.ID, day, product, stockout); err != nil {
					return err
				}
				for _, slot := range []string{"上午", "下午"} {
					units := 20 + i%3
					if slot == "下午" {
						units = 30 + i%3
					}
					if product == "美式咖啡" {
						units = 18 + i%2
						if slot == "下午" {
							units = 15 + i%2
						}
					}
					if product == "冰拿铁" && slot == "下午" && current {
						switch scenario.ID {
						case "promo", "stock":
							units = 16 + i%3
						case "mixed":
							units = 18 + i%3
						}
					}
					price := 20
					if product == "美式咖啡" {
						price = 16
					}
					if active {
						price = 18
					}
					if _, err := r.db.Exec(ctx, `INSERT INTO sales(scenario_id,date,product,time_slot,units,orders,revenue) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, scenario.ID, day, product, slot, units, units, units*price); err != nil {
						return err
					}
				}
			}
		}
	}
	return nil
}

func (r *Repository) Scenarios(ctx context.Context) ([]operation.Scenario, error) {
	rows, err := r.db.Query(ctx, `SELECT id,name,description FROM scenarios ORDER BY name, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []operation.Scenario{}
	for rows.Next() {
		var v operation.Scenario
		if err = rows.Scan(&v.ID, &v.Name, &v.Description); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func (r *Repository) Sales(ctx context.Context, q diagnosis.Query) ([]operation.Sale, error) {
	rows, err := r.db.Query(ctx, `SELECT to_char(date,'YYYY-MM-DD'),product,time_slot,units,orders,revenue FROM sales WHERE scenario_id=$1 AND product=$2 AND date BETWEEN $3 AND $4 ORDER BY date,time_slot`, q.ScenarioID, q.Product, q.StartDate, q.EndDate)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []operation.Sale{}
	for rows.Next() {
		var v operation.Sale
		if err = rows.Scan(&v.Date, &v.Product, &v.TimeSlot, &v.Units, &v.Orders, &v.Revenue); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func (r *Repository) Promotions(ctx context.Context, q diagnosis.Query) ([]operation.Promotion, error) {
	rows, err := r.db.Query(ctx, `SELECT to_char(date,'YYYY-MM-DD'),product,active,discount_percent FROM promotions WHERE scenario_id=$1 AND product=$2 AND date BETWEEN $3 AND $4 ORDER BY date`, q.ScenarioID, q.Product, q.StartDate, q.EndDate)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []operation.Promotion{}
	for rows.Next() {
		var v operation.Promotion
		if err = rows.Scan(&v.Date, &v.Product, &v.Active, &v.DiscountPc); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func (r *Repository) Inventory(ctx context.Context, q diagnosis.Query) ([]operation.Inventory, error) {
	rows, err := r.db.Query(ctx, `SELECT to_char(date,'YYYY-MM-DD'),product,stockout_hours FROM inventory WHERE scenario_id=$1 AND product=$2 AND date BETWEEN $3 AND $4 ORDER BY date`, q.ScenarioID, q.Product, q.StartDate, q.EndDate)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []operation.Inventory{}
	for rows.Next() {
		var v operation.Inventory
		if err = rows.Scan(&v.Date, &v.Product, &v.StockoutHours); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func (r *Repository) Context(ctx context.Context, q diagnosis.Query) ([]operation.Context, error) {
	rows, err := r.db.Query(ctx, `SELECT to_char(date,'YYYY-MM-DD'),city,rain_mm,event,source_type FROM local_context WHERE scenario_id=$1 AND date BETWEEN $2 AND $3 ORDER BY date`, q.ScenarioID, q.StartDate, q.EndDate)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []operation.Context{}
	for rows.Next() {
		var v operation.Context
		if err = rows.Scan(&v.Date, &v.City, &v.RainMM, &v.Event, &v.SourceType); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
func (r *Repository) Period(ctx context.Context, q diagnosis.Query) (operation.Period, error) {
	p := operation.Period{Start: q.StartDate, End: q.EndDate}
	err := r.db.QueryRow(ctx, `SELECT COALESCE(SUM(units),0),COALESCE(SUM(orders),0),COALESCE(SUM(revenue),0),COUNT(DISTINCT date) FROM sales WHERE scenario_id=$1 AND product=$2 AND date BETWEEN $3 AND $4`, q.ScenarioID, q.Product, q.StartDate, q.EndDate).Scan(&p.Units, &p.Orders, &p.Revenue, &p.Days)
	return p, err
}
func (r *Repository) SetStockoutCorrection(ctx context.Context, scenarioID string, enabled bool) error {
	hours := 0
	if enabled {
		hours = 3
	}
	_, err := r.db.Exec(ctx, `UPDATE inventory SET stockout_hours=$1 WHERE scenario_id=$2 AND product='冰拿铁' AND date BETWEEN '2026-11-20' AND '2026-11-26'`, hours, scenarioID)
	return err
}
