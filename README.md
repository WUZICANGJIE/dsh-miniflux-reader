# Miniflux Reader

**简体中文** · [English](https://github.com/WUZICANGJIE/dsh-miniflux-reader/blob/main/docs/README.en.md)

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 侧栏读 Miniflux 订阅。想深入了解某篇文章，可以先看摘要，再开新对话提问。

![Miniflux 阅读器：订阅列表、文章正文和摘要（示例数据）](https://raw.githubusercontent.com/WUZICANGJIE/dsh-miniflux-reader/main/docs/images/overview.png)

## 安装（DSH Web 0.4）

```sh
dsh plugin --profile web add dsh-miniflux-reader
```

刷新 DSH 网页。

## 开始使用

1. 打开 **插件 → Miniflux 阅读器 → 设置**，填入服务器地址和 Miniflux API 令牌，点「保存并测试」。
2. 在侧栏打开 **Miniflux**，选一篇文章。已读状态和收藏会同步到 Miniflux，收藏需要 Miniflux 2.3.2 或更新版本。
3. 点「总结」生成摘要，或点「讨论」在新会话里打开一份可编辑的草稿。长文只带入前 6,000 个字符。**草稿不会自动发送。**

「讨论」默认跟随最近使用的工作区。要固定位置，在插件设置的 **讨论工作区** 中选择已有工作区，点「保存并测试」。如果它不可用，请重新选择；阅读器不会改用其他工作区。

## 谁能看到文章？

普通阅读不调用模型。点「总结」会把正文发给你选择的模型供应商；旧版 `deepseek-api` 配置则直连 DeepSeek API。令牌保存在 DSH 凭据库。

在插件设置里，可为「文章摘要」单独选模型和推理等级。摘要不关联对话，默认用 DSH 默认模型和它支持的最低推理等级。选「使用辅助模型」会跟随 **设置 → 模型**，供应商可能不同；自动模式找不到候选时会用主模型。

升级后，原来固定的模型、试用版辅助模型或直连 API 会继续生效。要切换，先确认「文章摘要」里的供应商，再点 **改用「文章摘要」设置** 和 **保存并测试**。

<details>
<summary>「全部标为已读」会影响哪些文章？</summary>

选中分类或订阅源时，只处理该范围。两者都没选时，处理主阅读流里的所有可见未读文章，包括还没加载的文章，不限于当前视图。搜索时此功能不可用。

处理主阅读流前，插件会检查服务器版本和未读列表。如果不能确认是 Miniflux 2.3.6 或更新的稳定版、未读超过 10 万条，或无法取得完整的文章 ID 列表，插件不会更改已读状态。

</details>

---

[npm](https://www.npmjs.com/package/dsh-miniflux-reader) · [MITNC-1.0 (MIT + NO CLAUDE)](https://github.com/WUZICANGJIE/dsh-miniflux-reader/blob/main/LICENSE) · [上游 MIT 声明](https://github.com/WUZICANGJIE/dsh-miniflux-reader/blob/main/NOTICE)

代码由 AI 编写，未经完整安全审计。
