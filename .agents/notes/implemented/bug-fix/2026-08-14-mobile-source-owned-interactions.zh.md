# Agent Note: 移动端交互归源码组件所有

Status: implemented

[English](2026-08-14-mobile-source-owned-interactions.md) | 中文

## 问题

已部署的 Web profile 把移动端行为放在本地编译包覆盖中，而不在 monorepo 源码中。这些覆盖通过生成的 CSS Module hash 选择组件内部结构，围绕同一个 toggle 操作重复绑定 touch 与 click 路径，直接修改由 React 控制的布局属性，并在包生命周期之外创建 document 监听器和兜底文件输入框。重新构建可能改变 hash 或替换本地 bundle，同时 profile patch 仍保持启用，导致源码树、测试和运行页面描述出不同的产品。

## 决策

移动端行为由拥有相应交互的包实现。`ui-layout` 在宽度小于 769px 时把侧边栏和详情栏转换为固定抽屉，并拥有侧边栏遮罩、Escape 监听器和幂等的 `closeSidebar()` store／service 操作。`ui-conversation` 拥有移动端侧边栏入口，以及通过 React ref 管理且限制为 `image/*` 的图片选择器；粘贴、拖放与选择器共用既有图片加入检查。`ui-settings-general` 拥有铺满视口的移动端面板，只渲染一个由设置标题标注的分区 select 和本地化关闭控件。`ui-settings-models` 通过语义化 CSS Module 类拥有窄屏行布局。

源码使用 media query 和组件自有类，而不依赖生成后的 bundle hash。React 与布局 store 仍是布局状态的唯一写入者。DOM 监听器由组件 effect 创建并清理，每项操作只接收一条指针事件路径。

## 曾考虑的替代方案

**保留独立的 profile-only 响应式包。** 否决，因为它仍会依赖私有 DOM 结构，也不会随被修改的源码包版本一同演进。

**创建一个受跟踪的全局响应式插件，跨包选择所有功能组件。** 否决，因为跨包选择器只是用更稳定的名称重新制造生成 hash 与所有权问题；每个功能包已经拥有正确的组件和 CSS 生命周期。

**保留只会 toggle 的遮罩处理，再抑制重复事件。** 否决，因为事件抑制不能让反向操作变为幂等。关闭请求即使传递两次，也必须保持关闭。

## 测试

组件测试覆盖图片选择器、设置分区 select、标题栏侧边栏回调和布局关闭操作。布局测试固定窄屏抽屉状态，并证明重复的遮罩／关闭请求不会重新打开侧边栏。CSS 测试断言模型编辑器自带其移动端规则。组装后的 Web replay 通道验证由源码构建的浏览器界面，而不是 profile 本地 bundle。

## 后果

桌面端几何和既有移动端交互方向保持不变，同时移动端行为可以从仓库稳定复现。重建某个包可以改变 CSS Module hash，而不会破坏其他包；停止插件会随所属 React 树移除监听器；profile 不再需要为这些交互保留本地编译覆盖。
