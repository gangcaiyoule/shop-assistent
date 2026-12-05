# 店知开发约定

## 前端组件

- 新增或修改界面时，优先复用 `frontend/src/components/ui` 里的组件。
- 选型、引入或修改 shadcn/ui 组件时，使用本项目的 `$shadcn` Skill（`.agents/skills/shadcn/SKILL.md`）。从 `frontend` 目录查看 `components.json` 和已有组件，按项目的导入别名、底层组件库和主题约定接入。
- 左侧导航等可展开、收起的侧栏优先考虑 `Sidebar`。需要拖动分隔线调宽的布局优先考虑 `Resizable`。
- 替换现有组件时，保留原有交互和键盘操作。涉及桌面侧栏时，检查窄窗口的布局、面板宽度恢复，以及收起或重开助手时的选区状态。

## Worktree 与验证

- 新建 worktree 后，将源 checkout 根目录的 `.env` 复制到新 worktree 根目录；目标文件已存在时不覆盖，且不得提交到 Git。
- 新建 worktree 后，依赖不会从原 checkout 自动复制。运行桌面客户端前，在根目录执行 `npm ci`，在 `frontend` 目录执行 `pnpm install --frozen-lockfile`。
- 修改桌面客户端或其前端后，运行根目录的 `npm run desktop:build`，同时验证桌面端 TypeScript 编译和前端打包；不能只验证前端构建。

## Pull Request

- 桌面客户端相关改动默认从 `desktop` 分支创建工作分支，并将 PR 的目标分支设为 `desktop`；用户另有指定时以用户要求为准。
