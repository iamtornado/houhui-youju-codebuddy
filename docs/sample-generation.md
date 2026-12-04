# 合成样例生成方法

本文档说明随仓双人中文合成样例的来源与复现方法。样例只用于公开仓库、CI 与离线演示，**不是真实会议录音，也不是机器转写结果**。

## 1. 样例内容

- 文件：`samples/demo-meeting.wav`
- 时长：27.5 秒；16 kHz、16 bit、单声道 PCM
- 说话人：S1、S2 交替发言（匿名编号，无名单、无声纹、无实名推断）
- 会话主题：下周发布安排，含 1 条决定、1 条未决定的提议、3 条待办
- 预期结果：`samples/expected.json`

## 2. 生成步骤（离线、确定性）

```bash
node scripts/generate-sample.js            # 生成 demo-meeting.wav
node scripts/generate-sample.js --check    # 校验文件与确定性生成结果一致
node scripts/build-manifest.js             # 生成 samples/manifest.json（哈希清单）
```

生成脚本用固定公式合成两段不同基频的波形（S1=220 Hz，S2=330 Hz），带淡入淡出与轻微颤音，不使用随机数、不调用网络、不依赖任何模型。相同脚本与参数会得到逐字节相同的 WAV 文件。

## 3. 身份校验

- WAV 样例的 SHA-256 固定在 `samples/expected.json` 的 `pinnedWavSha256`：
  `b405467174c3e0404b98d9cfbc555c6b8fe4a5d9f4d4cfd1a67eb72b7467d951`
- `scripts/build-manifest.js` 会校验 WAV 文件的哈希和字节数必须与固定值一致，否则构建失败。
- 服务端启动时读取 `samples/manifest.json`；上传文件的 SHA-256 必须命中清单中的某一条，且扩展名与文件头一致，才会返回该样例的预期结果。
- 其它任何录音（包括内容被篡改的同名文件）都不会命中清单，服务端只返回“未登记的合成样例”拒绝信息，不返回任何转写、纪要、待办或来源时间。

## 4. MP3 / M4A 样例

WAV 是随仓的唯一源文件。MP3/M4A 由 Docker 构建阶段的 ffmpeg 从同一 WAV 转码得到，并即时计算哈希写入清单：

```bash
node scripts/prepare-samples.js   # 需要 ffmpeg 在 PATH 中；无 ffmpeg 时只生成 WAV 条目
```

转码命令固定为 64 kbps 单声道，转码产物不进入 Git（见 `.gitignore`）。由于不同 ffmpeg 版本产出字节可能不同，MP3/M4A 不固定哈希，而是在可信的构建步骤中从已校验的 WAV 派生后登记。

## 5. 双模型路径（已实现，默认关闭，未发起真实请求）

`src/model-adapter.js` 保留隔离接口：默认仍只用 `OfflineDemoAdapter`（按哈希命中清单返回预期结果）。`DualModelAdapter` 已实现 MOSS → Qwen 两段处理，但必须由服务端环境变量显式启用，且没有内置地址、密钥或默认回退；本工作区未配置这些变量、未调用任何真实接口。

MOSS 适配器固定使用 multipart `/audio/transcriptions` 与 `response_format=diarized_json`，对说话人和时间戳做校验归一化；Qwen 适配器只输出严格 JSON，所有行动项来源必须命中现有转写片段，明确搁置的事项不生成待办。网络实现可注入 mock，测试全部在 mock 下运行。详见 `README.md` 第 5 节。
