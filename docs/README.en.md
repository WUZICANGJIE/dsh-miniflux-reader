# Miniflux Reader

[简体中文](../README.md) · **English**

Read your Miniflux feeds in the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) sidebar. Get a quick summary or bring an article into a new chat to ask a question.

![Feed list, article and summary in Miniflux Reader with sample data](images/overview.png)

## Install (DSH Web 0.4)

```sh
dsh plugin --profile web add dsh-miniflux-reader
```

Reload DSH Web.

## Get started

1. Open **Plugins → Miniflux Reader → Settings**. Enter the server URL and Miniflux API token, then click **Save and test**.
2. Select **Miniflux** in the sidebar and open an article. Read status and stars sync with Miniflux. Starring requires Miniflux 2.3.2 or later.
3. Click **Summarize** for a summary, or **Discuss** to open an editable draft in a new chat. Longer articles are clipped to the first 6,000 characters. **You decide when to send it.**

**Discuss** uses the most recently used workspace by default. To pin one, choose an existing **Discussion workspace** in the plugin settings and click **Save and test**. If it becomes unavailable, choose another one. The reader won’t switch workspaces for you.

## Who sees the article?

Reading alone makes no model calls. **Summarize** sends the article text to your selected model provider. The legacy `deepseek-api` setting sends it directly to the DeepSeek API. DSH stores the token in its credential store.

Choose a model and reasoning level under **Article summary** in the plugin settings. Summaries run outside chat, so the primary model is the DSH default. The reader uses its lowest supported reasoning level by default. **Use auxiliary model** follows **Settings → Models** and may change providers. If Automatic finds no match, DSH uses the primary model.

Upgrading preserves a pinned model, the trial’s auxiliary model or a direct API connection. To switch, check the provider under **Article summary**, click **Use Article summary settings**, then **Save and test**.

<details>
<summary>What does “Mark all read” cover?</summary>

If you select a category or feed, the action applies only there. Otherwise it covers all unread articles visible in the main feed, including those not yet loaded, regardless of the current view. The action is unavailable during a search.

For the main feed, the reader makes no changes if it cannot confirm a stable Miniflux release of 2.3.6 or later, if there are more than 100,000 unread articles, or if it cannot retrieve the full list of IDs.

</details>

---

[npm](https://www.npmjs.com/package/dsh-miniflux-reader) · [MITNC-1.0 (MIT + NO CLAUDE)](https://github.com/WUZICANGJIE/dsh-miniflux-reader/blob/main/LICENSE) · [Upstream MIT notice](https://github.com/WUZICANGJIE/dsh-miniflux-reader/blob/main/NOTICE)

AI wrote the code. It has not had a full security audit.
