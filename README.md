# Mod Manager · 模组管理器

面向 Foundry VTT V13 的依赖感知模组管理器。默认用紧凑的单栏列表管理启停，配合星标和搜索筛选；详情与交互式依赖关系图按需打开。

产品目标、体验与成功标准见 [DESIGN.md](DESIGN.md)；安装与操作说明见 [module/README.md](module/README.md)。

## 能力

- **紧凑依赖列表**：自动识别公共基础库并拆分独立功能生态，以完整树导线表示主从关系；开关始终对齐，单行显示名称和状态图标。支持整组折叠或切换到平铺视图，详情按选中项显示。
- **星标工作区**：星标按用户保存在客户端设置中，顶部单行卡片支持直接启停、打开详情和关系图。
- **弹出式依赖关系图**：从顶栏、分组标题、模组行、星标区或详情栏按需弹出，支持“当前分组 / 焦点 / 星标 / 全部”四种视角、图上直接操作及定位回主清单。
- **搜索与筛选**：合并在同一工具栏；名称、标识、作者、简介、标签和依赖名称都可搜索。搜索或筛选时自动展开匹配分组，清除条件后恢复原折叠状态。
- **安全启停**：先在本地计划中修改；启用自动纳入必需依赖，停用级联停用下游，必需模组、缺失依赖、版本不兼容和冲突都有明确处理。
- **入口切换**：设置中的“使用 Foundry 原生模块管理器”决定设置侧栏按钮的行为；本管理器也可从设置菜单或 `Ctrl+Shift+M` 打开。
- **状态可解释**：区分已加载、已保存配置和编辑计划；保存后提示重载，不静默改变世界。

## 目录

- `module/`：Foundry 模块源码，可直接放入 `Data/modules/mod-manager/`。
- `module/scripts/catalog.mjs`：依赖分组、问题检测、筛选与启停计划的纯逻辑。
- `module/scripts/graph-layout.mjs`：确定性力导向布局、组件打包与视图适配。
- `module/scripts/app.mjs`：ApplicationV2 分组工作台、星标区、详情检视器与弹出式关系图。
- `module/scripts/main.mjs`：设置、设置菜单、快捷键与原生按钮拦截。
- `module/styles/mod-manager.css`：工作台组件样式，颜色只取共享灰紫主题的 `--bf-*` 令牌，同一套规则覆盖 Foundry 明暗两种配色。
- `module/styles/shared/theme.css`：由同级 [Bifrost](../bifrost/README.md#界面主题) 同步生成的共享主题，提供色板、窗口外框与原生控件配色；Bifrost 源文件更新后运行 `npm run sync:shared`。
- `tests/`：领域逻辑、分组、布局和 DOM 行为测试。
- `tools/package.mjs`：生成发行 ZIP；`tools/check-lang.mjs`：检查本地化键覆盖；`tools/sync-shared.mjs`：同步或校验共享主题。
- `dist/`：打包输出，不纳入版本管理。

## 开发与验证

在项目目录运行：

```sh
npm ci
npm test
npm run check
```

`npm test` 运行领域、分组、布局和 jsdom 界面测试；`npm run check` 校验共享主题与 Bifrost 源文件零漂移（缺少同级 `bifrost` 检出时跳过），并检查本地化键、脚本与打包工具语法以及 `types/catalog.d.ts` 与核心脚本（`tsc --noEmit`）的静态类型。

界面变更通过隔离的 Foundry V13 实例验证：使用工作区根目录的 `tools/fvtt-dev.mjs` 将 `module/` 链接到隔离数据目录，使用独立世界副本和端口，不修改正在运行的用户世界。

自动测试使用模拟 Foundry 环境；实机观察和夹具测试在报告中分别说明。

## 打包与部署

```sh
npm run package
```

输出 `dist/mod-manager-v<version>.zip`，压缩包顶层为 `mod-manager/`。安装时把该目录放入 Foundry 数据目录的 `Data/modules/`，重启 Foundry，在世界的模组管理中启用 **Mod Manager · 模组管理器**，保存并重载。

开发源码、运行副本和测试世界分开管理；本仓库中的修改不会自动同步到 Foundry 运行目录。

## 边界

Mod Manager 管理已安装模组的世界级启停，不安装、更新、卸载模组，也不改变加载顺序。启停写入核心世界设置 `core.moduleConfiguration`；保存后需要重载世界才能生效。星标与折叠状态是客户端体验，星标与窗口位置持久化在客户端设置中，不影响其他用户。仅拥有“修改设置”权限的用户可以修改启停。

## 版本

0.2.0 — 紧凑单栏列表、连续树导线、组内直接关系高亮及按需详情。完整记录见 [版本记录](module/README.md#版本记录)。
