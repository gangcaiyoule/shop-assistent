# 店知开发约定

## 前端组件

- 新增或修改界面时，优先复用 `frontend/src/components/ui` 里的组件。
- 选型、引入或修改 shadcn/ui 组件时，使用本项目的 `$shadcn` Skill（`.agents/skills/shadcn/SKILL.md`）。从 `frontend` 目录查看 `components.json` 和已有组件，按项目的导入别名、底层组件库和主题约定接入。
- 左侧导航等可展开、收起的侧栏优先考虑 `Sidebar`。需要拖动分隔线调宽的布局优先考虑 `Resizable`。
- 替换现有组件时，保留原有交互和键盘操作。涉及桌面侧栏时，检查窄窗口的布局、面板宽度恢复，以及收起或重开助手时的选区状态。
