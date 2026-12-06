# 会后有据

> 默认是离线演示，不需要模型账号。[主分支 CI（`81599b5`）](https://github.com/iamtornado/houhui-youju-codebuddy/actions/runs/47620008205) 已通过 Node 测试、Docker 构建与健康检查。独立的真实模型验收见第 7.1 节。

「会后有据」面向会议结束后的查看与核对场景：上传本地中文录音后，查看转写、可编辑纪要、思维导图和待办，通过来源时间回到原音频核对，并导出 Markdown / SVG / CSV。

## 1. 本地运行

需要 Node.js 20+（无第三方依赖）。默认仅监听回环地址，不暴露公网。

```bash
npm run prepare:samples   # 生成/复验合成样例并构建哈希清单
npm test                  # 自动测试
npm start                 # 默认 http://127.0.0.1:3000/
```

也可以用完整路径运行，例如 `node scripts/prepare-samples.js`、`node --test test/*.test.js`、`node src/server.js`。

页面打开后，点击「下载合成样例 WAV」，再上传该文件。音频是用来区分两个说话人的**测试音，不含真实对话**；页面显示按文件哈希匹配的**预置结果**，用于练习回听定位、编辑和导出，不是实时语音识别。默认模式会拒绝其他文件，包括被改动的同名文件。

## 2. Docker 运行

```bash
docker build -t houhui-youju:local .
docker run --rm -p 127.0.0.1:3000:3000 houhui-youju:local
# 浏览器打开 http://127.0.0.1:3000/
```

容器构建阶段用 ffmpeg 把随仓 WAV 转码成 MP3 / M4A，并把三者登记进哈希清单；无 ffmpeg 时只登记 WAV。构建上下文由 `.dockerignore` 收窄：`.env`、`.env.*`、本地音频与运行数据不会进入镜像，随仓固定合成样例保留。

默认请只映射到 `127.0.0.1`。若确需跨机（仅限可信内网）访问，**默认且只允许离线合成样例演示**：不设置任何模型地址、密钥或 `ENABLE_REAL_MODE`，也不要把端口暴露到公网。服务在检测到真实模式与非环回绑定组合时会拒绝启动。

## 3. 目录说明

| 路径 | 作用 |
| --- | --- |
| `docs/requirements.zh-CN.md` | 需求说明（只读输入） |
| `docs/sample-generation.md` | 合成样例生成方法与身份校验说明 |
| `samples/demo-meeting.wav` | 随仓双说话人测试音（确定性生成，不含语音） |
| `samples/expected.json` | 该样例的预期转写/纪要/思维导图/待办与来源时间 |
| `samples/manifest.json` | 样例哈希清单；上传文件必须命中才能出结果 |
| `src/security.js` | 上传格式/文件头校验、路径防护、导出注入转义 |
| `src/model-adapter.js` | 模型适配隔离接口；默认离线，双模型需显式启用 |
| `src/model-config.js` / `src/model-http.js` | 显式环境配置、URL 校验、分模型超时与可注入网络层 |
| `src/runtime-guard.js` | 启动绑定守卫：真实模式仅允许环回监听 |
| `src/pipeline.js` | 上传/转写/整理/导出阶段状态与重试 |
| `src/exporter.js` | Markdown / SVG / CSV 导出 |
| `src/server.js` | 本地 HTTP 服务与 API |
| `public/` | 浏览器界面 |
| `test/` | 自动测试 |
| `runtime/uploads/` | 上传文件落盘目录，已被 `.gitignore` 排除 |

## 4. 演示边界

- 只支持本地上传 WAV / MP3 / M4A；不接会议链接，不提供全网搜索、自动派单或公网分享。
- 说话人只显示匿名编号 S1 / S2；待办负责人与日期缺失时显示「待确认」。
- 讨论中的提议标记为「提议（未决定）」，不写入决定。
- 机器结果不假定准确：结果页可编辑纪要/待办、标记来源「已核对 / 待核对」；修改会反映到导出结果。
- 双模型路径（MOSS 转写 → Qwen 整理）已实现但默认关闭：没有内置地址、密钥或默认回退；真实模型在独立授权环境验证，不由默认演示或 CI 调用。
- 不承诺保存期限或长期留存。

## 5. 双模型适配层（默认关闭）

只在服务端环境变量显式设置 `ENABLE_REAL_MODE=true` 时启用，且必须同时提供以下全部变量，缺一即拒绝启动，不会回退到离线结果或默认地址：

| 用途 | 必需环境变量 |
| --- | --- |
| MOSS 转写 | `MOSS_BASE_URL`、`MOSS_API_KEY`、`MOSS_MODEL` |
| Qwen 整理 | `QWEN_BASE_URL`、`QWEN_API_KEY`、`QWEN_MODEL` |
| 可选超时 | `MOSS_TIMEOUT_MS`、`QWEN_TIMEOUT_MS`（1000–60000 ms，默认 15000 ms） |

- 基础 URL 只允许 http(s) 绝对地址，禁止用户名/密码、查询串和片段；私有测试端点（如 `http://127.0.0.1:8080/v1`）可用。
- 有凭据的真实模式只允许环回监听；容器或非环回绑定即使配置完整也会在启动时拒绝，跨机运行只能使用离线合成样例。
- 客户端上传无法指定目标地址、模型名或凭据；配置只从上述环境变量读取，错误信息不打印变量值。
- MOSS 走 multipart `/audio/transcriptions`，固定 `response_format=diarized_json`；说话人归一化成 S1/S2，时间戳校验后保留秒数。
- Qwen 输出严格 JSON 纪要/思维导图/行动项；每条行动项必须引用已存在的转写片段 ID，否则拒绝；明确 `deferred` 的事项不生成待办；「截止日期更正为X」归一化为 `X`。若更正了截止时间，支持最终日期的转写片段排在 `sourceRefs` 首位，原提议作为补充来源；回听入口读取首条，用户仍可核对原话。Qwen 请求固定带 `reasoning_effort: "none"` 与 `max_tokens: 1400` 两个有界字段。
- 网络实现由调用方注入（测试注入同一个 mock 或分别注入两个 mock），禁止重定向，响应体上限 1 MiB；错误信息不记录密钥或音频内容。
- 响应字段与离线演示完全一致；默认演示和 CI 不设置上述变量，也不调用真实模型。

## 6. CI

`.github/workflows/ci.yml` 包含两个任务：

- `node --test test/*.test.js`（含样例确定性复验）
- `docker build` + 仅映射 `127.0.0.1` 启动容器 + `/api/health`、`/api/mode` 健康检查 + 下载合成样例校验 SHA-256；脚本用 `set -euo pipefail` 保证失败即退出，并对篡改副本做一次「校验确实会失败」的自检

## 7. 验证记录

### 7.1 独立环境的真实模型验证

- [PR #6](https://github.com/iamtornado/houhui-youju-codebuddy/pull/6) 对应的代码在独立授权环境，用合成中文录音跑通 MOSS 转写和 Qwen 整理，并在 Edge 验证来源时间回听、修改纪要标题、下载和核对 Markdown / SVG / CSV。该录音、模型实际输出及凭据不随仓公开；这次实测不等于全部浏览器用例已验收。

历史联调：

- 独立真实合成普通话验证记录：原先 Qwen 整理 60 秒超时；仅给 Qwen 请求增加 `reasoning_effort: "none"` 与 `max_tokens: 1400` 后，MOSS + Qwen 整轮 33 秒，得到两条有证据的待办，明确搁置的短信提醒未列入待办。
- 该记录来自独立验收环境，未附带任何内网地址、密钥或新 WAV。本工作区不配置真实模型、不访问网络，因此不声称本地已复现该耗时或结果。

### 7.2 历史开发环境验证（首轮记录）

- 已实测：`node --test test/*.test.js` 共 **41 项全部通过，0 失败**。mock 断言 Qwen 请求带 `reasoning_effort: "none"`、`max_tokens: 1400`；并验证更正日期时源片段重排、非更正保持原顺序、明确搁置不生成待办。
- 已实测：全部 JS 文件语法检查通过、IDE 诊断 0 错误/警告。
- 已实测：默认启动下 `/api/mode` 返回 `offline-demo`、`realModelEnabled=false`，响应中无地址或密钥字段；显式开启真实模式但缺配置时服务拒绝启动（退出码 1）。
- 已实测：`HOST=0.0.0.0` + `ALLOW_CONTAINER_BIND=1` + 完整真实模式配置时启动退出码 1，提示只允许环回监听；未发起网络请求。
- 已实测：审计快照中无 `.env*`、无随仓本地音频（仅保留 `samples/demo-meeting.wav`），分支仍为 `feat/meeting-minutes`。本机无 git 命令，未能执行 `git diff`，改用文件清单与关键文件 SHA-256 快照核对。

### 7.3 主分支 CI 与验收边界

- [主分支 CI（`81599b5`）](https://github.com/iamtornado/houhui-youju-codebuddy/actions/runs/47620008205)：Node 自动测试、Docker 构建、容器健康检查与合成样例哈希核验均通过。另保留[首版 CI 历史记录](https://github.com/iamtornado/houhui-youju-codebuddy/actions/runs/47250203704)。
- CI 不等于真实模型验证或浏览器交互验收。第 7.1 节是独立环境的真实模型记录。公开容器演示仍只接受预置合成样例；[验收清单](docs/requirements.zh-CN.md#L102)中的指定客户端全用例，不以 CI 或单次真实模型实测替代。
