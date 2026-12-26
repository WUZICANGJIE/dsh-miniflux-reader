# Miniflux Reader

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的侧栏阅读 Miniflux：浏览、搜索、标记已读和收藏。普通阅读不调用模型；手动总结会把文章正文发给所选的 DSH 模型供应商。若仍在使用旧版 `deepseek-api` 摘要配置，请求会直接发给 DeepSeek API。

```sh
dsh plugin --profile web add dsh-miniflux-reader
```

重启 DSH 并刷新页面。从侧栏打开 **Miniflux → 设置**，填写 Miniflux 地址和 API token，再点「保存并测试」。Token 存在 DSH 凭据库里；收藏需要 Miniflux 2.3.2 或更新版本。

未选分类或订阅源时，「全部已读」只标记主阅读流中的可见未读文章（含未加载的文章），不受当前视图影响。选中分类或订阅源时只标记该范围；搜索时禁用。主流「全部已读」每次都会先检查 Miniflux 版本。无法确认是 2.3.6 或更新的稳定版、主流未读超过 10 万条或无法获取完整 ID 列表时，不会写入。

排错时在 DSH 宿主的标准错误（stderr）中搜索 `[miniflux-reader]`。失败日志只含操作、阶段和错误分类，不含文章、标识符或凭据。

开发：Node.js 24.9+，运行 `npm ci`、`npm test`。修改前端后运行 `npm run build`。

这是纯 vibe coding 产物：代码由 AI 编写，未经完整安全审计。自 0.2.0 起采用 [MITNC-1.0（MIT + NO CLAUDE）](LICENSE)。上游代码仍按 MIT 授权，见 [NOTICE](NOTICE)。
