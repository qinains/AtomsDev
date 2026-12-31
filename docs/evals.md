# 模型与 Agent 回归评测

源码覆盖率回答「工作室哪些分支执行过」。这里另测「面对相同请求，Agent 能交付能用的应用吗」。没有拿生成代码做字符串比对，也不采信模型自评。日常 CI 只运行固定正反例，真实推理必须显式加 `--live`。

## 先试离线测试

```bash
npm ci
npx playwright install chromium --only-shell
npm run test:eval
```

[用例](../scripts/eval/cases.mjs)先确定需求和预期交互。输入是固定提示，不把断言脚本给模型。测试同时投喂应当失败的错误实现，防止检查器只看到静态文字就通过。

| 场景 | 验证什么 | 反例 |
| --- | --- | --- |
| counter | 初始 0，连续加两次、归零、再加一次 | 静态摆出所有数字、清零不生效 |
| list | 输入两条不同文本，按行定向删除，确认另一行不受影响 | 新增时覆盖旧行、删除时清空全部 |
| revision | 公交卡初始 30，买票扣 7；下一轮新增充值 20，交替操作得到 23、43、36、56 | 改版后遗忘票价、两个按钮维护不同余额 |

## 真实产品评测

在基础三题之外，`--suite product` 启用六个独立场景。题集只包含合成数据，图片为自行绘制的活动卡片截图，不会上传本机工作文件。

| 场景 ID | 实际输入与判定 | 不作何种承诺 |
| --- | --- | --- |
| [meditation](../scripts/eval/product.mjs) | 390px 手机网页，真实计时、暂停冻结、继续、重置、检查水平溢出 | 不等于原生真机或完整一分钟后台计时 |
| [ledger](../scripts/eval/product.mjs) | 按分计算三笔收支，删除指定记录，验证负余额，两次销毁并重建预览后复核数据 | 不验证跨设备同步 |
| [spreadsheet](../scripts/eval/media.mjs) | 在本地构造 XLSX，经工作室真实解析器读取；模型只拿到文本附件，按门店筛选后检查商品和销量 331 → 165 → 166 → 331 | 不覆盖复杂公式、合并单元格 |
| [vision](../scripts/eval/media.mjs) | 将本地绘制的 PNG 发给视觉模型，不在提示词中抄入标题和场地；检查文字、左右布局、预约和取消 | 插画、配色和细节须对照截图，不按像素判分 |
| [memory](../scripts/eval/long.mjs) | 一次创建、九次修改；第九轮引用首轮会员规则，最后验证新单价、加急、配送、会员减免、找零和清空 | 终态通过不代表中间每一版都可用 |
| [repair](../scripts/eval/long.mjs) | 先在浏览器复现报名清单去重故障，再把故障源码交给模型；同一套断言检查去重、原有整理和保留输入 | 仅覆盖一个已知故障，不能代表普遍自修复率 |

```bash
# 默认只显示题目和最大任务数，不发模型请求
npm run eval:ai -- --suite product

# 实际跑六题，最多 15 次 Agent 任务，每个任务内部可多轮推理
AI_PROVIDERS_FILE=deploy/providers.deepseek.json npm run eval:ai -- \
  --suite product --provider deepseek-responses --live --out product-first --evidence

# 仅重测一个场景，重复三次；开启反馈修复，最多消耗 6 次任务
npm run eval:ai -- --suite product --case meditation --repeat 3 --repair --live --out timer-repair
```

完整题集需要启用识图的 Provider。先通过 `--case` 选非图片题也可以使用纯文本模型。默认 `--max-tasks 15` 在首次调用前检查计划上限；产品全套启用 `--repair` 后最高 21 次，须显式提高上限。该上限不是 Token 或金额预算。`repair` 是固定的故障题，和全局 `--repair` 允许的额外一次反馈重试不同。

每完成一题就更新报告。若中途终止，已完成的记录仍可检查，但不能拿缺题的报告判定漂移。视图证据是可选项：`--evidence` 在 `.local/evals/<名字>/` 写入初始预览和参考图，截图在交互前采集，不是通过证明。报告中的 `manualReview` 是待复核问题，不计为自动通过。不要将未经检查的截图直接公开。

## 自主检索盲测

十轮题即使通过，也不一定是主动检索：第一轮可能始终在工作集，或者被系统按编号召回。为此增加了独立的 [retrieve 场景](../scripts/eval/context.mjs)。从三轮历史检查点开始，原编号只存在于折叠的第二轮，当前代码、可见对话、摘要均不含答案。用户说「按之前约定」，不提供轮次、工具名或编号。必须满足两个条件：

1. 存在模型发起的 `context_history` 读取或编辑动作。仅保存摘要（memory）或系统按轮次补回（recall）不计。
2. 在隔离浏览器连续点击东区、西区、东区，三次输出都符合旧约定。仅做检索而没有正确实现不算通过。

```bash
AI_PROVIDERS_FILE=deploy/providers.deepseek.json npm run eval:ai -- \
  --suite context --provider deepseek-responses --repeat 3 --max-tasks 3 --live --out retrieval
```

使用同一 DeepSeek Responses 配置和同一题集指纹，无额外修复。下表对照各次报告的 `runs[].context` 和交互结果。上下文日志只记录动作名、ID、条数和摘要长度，不记录工具参数或笔记正文。

| 版本 | 实测 | 三次运行观察 |
| --- | --- | --- |
| [2549c9d](evidence/context-responses-v1.json) | 2/3 | 两次搜索或读取成功。第三次只保存了记忆，没有查询，编号断言失败。报告未记录按钮实际返回的文字。 |
| [0b76d9d](evidence/context-responses-v2.json) | 3/3 | 在工作视图显式列出折叠编号并提示按需查找。两次 read，另一次 list 通过摘录获取约定，三次都保留了第二轮；没有系统按编号召回。 |

这验证了**具备并实际使用**自主检索能力，不保证每次都会用。重复次数少，且 Agent 版本变化，不能据此推断底层模型变强。评测从合成检查点启动，不测长时间运行时的存储容量。

## 产品复测与离线复验

下列七次均用相同的六题、原始断言、每题一次、不开启额外修复。保留所有结果，不以最佳值替代最近一次。公开报告可核对题目、通过数、失败类别及用量；下表对页面结构和具体交互的分析还使用了当时保留的本地候选代码，公开 JSON 不含这些代码。

| 报告 | 通过 | 十轮修改 | 未通过的场景 |
| --- | ---: | --- | --- |
| [首次](evidence/product-responses-v1.json) | 4/6 | 终态断言失败 | 计时器运行异常、十轮修改 |
| [增加诊断](evidence/product-responses-v2.json) | 5/6 | 通过 | 计时器读数在 aria-hidden 祖先下，无法按角色访问 |
| [补充可访问性校验](evidence/product-responses-v3.json) | 3/6 | 通过 | 计时器选择器歧义、记账重载时重复换算金额、参考图标签位置错误 |
| [工作集提示调整](evidence/product-responses-v4.json) | 5/6 | 第 4 轮预算耗尽 | 未完成十轮修改，不是终态算错或已证实遗忘 |
| [跨版本验收 e1b3e87](evidence/product-responses-v5.json) | 5/6 | 通过 | 计时器的初始读数未通过 60 秒断言，未保留候选，不能据此推断具体原因 |
| [初始值与重置约束 b1c4556](evidence/product-responses-v6.json) | 5/6 | 第 6 轮预算耗尽 | 第 6 轮用了 7 次调用，未交付；计时器通过 |
| [临近预算恢复草稿 c824b02](evidence/product-responses-v7.json) | 5/6 | 通过 | 参考图中的「山野计划」同时出现于 SVG 和右侧标签，严格定位命中两个元素 |

**相同分数掩盖了不同问题。** 第五次与第七次的逐题比较显示，计时器由失败转为通过，参考图反向退化。六题总输入从 64,657 增至 102,966 Token；不能宣称这次改动降低了成本。第七次的十轮题每轮最多调用 5 次，未触发第 6 次调用的草稿恢复逻辑；该逻辑由[确定性测试](../server/agent/budget-draft.test.ts)单独验证。每个版本只运行一遍，不能归因于模型本身或某一行代码。

**不用密钥或浏览器即可核对两份报告。** 在仓库根目录执行以下命令，直接调用[逐题比较器](../scripts/eval/score.mjs)，不会发起新推理，也不会改写本机基线：

```bash
node --input-type=module -e '
import {readFileSync} from "node:fs"
import {compare} from "./scripts/eval/score.mjs"
const report = v => JSON.parse(readFileSync("docs/evidence/product-responses-v"+v+".json", "utf8"))
console.log(compare(report(5), report(7)))
'
```

预期 `comparable: true`、`improvements: ['meditation']`、`regressions: ['vision']`，并提示代码版本变化。对比其他版本时也要核对是否完整跑完十轮，不能把少跑的轮次当作 Token 优化收益。

第二次的失败候选，仅去掉计时器祖先的 aria-hidden 后原检查通过，已经增加[静态检查回归](../server/agent/validate.test.ts)。第三次计时器同时保留了禁用的「开始」和可用的「继续」，原检查匹配两个按钮而失败。单独用精确「继续」复验通过，说明这里有**评测器歧义**；原始结果仍记失败。第四次计时器按原检查通过。各次生成物不同，不能把这些新发现归因到没有保留源码的首次失败。

加 `--save-candidates` 可选择保留进入验收的合成用例源码快照，默认关闭。目录位于被 Git 忽略的 `.local/evals/<名字>/`，候选文件按 0600 写入，不随报告发布。诊断仅保留错误类别、可用的 srcdoc 坐标和断言位置。故障题 `seed` 的运行异常是预期行为。

```bash
# 首次生成需模型额度，注意使用尚未存在的报告名
npm run eval:ai -- --suite product --case meditation --live --out timer --save-candidates
# 重放同一份候选，不调用模型：参数依次为报告名、题目、轮次、阶段
npm run eval:replay -- timer meditation 1 initial
```

阶段可取 seed、initial、repaired，默认 1 / initial。离线只重放浏览器交互，不重放模型的选取决策，不能替代自主检索判定。需要对照图片时另加 `--evidence`。

## 长任务对照复测

**最后一次：十轮修改完成，浏览器终态验收通过。** 这是单题复测，不把旧的六题报告改成 6/6。[逐轮数据](evidence/long-task.json)保留每次尝试的版本、工具清单、评测指纹、上下文动作、读取区间、模型上报用量和失败位置，不含项目源码与凭据。

针对上次整套评测中第 4 轮预算耗尽的问题，单独复跑同一个 [memory 场景](../scripts/eval/long.mjs)。均使用 DeepSeek Flash、Responses 协议和同版 Chromium，保持每次构建 7 次调用、240,000 输入字符和 25,000 输出 Token 的上限。未开启额外修复轮，也不让评测器自动批准预算续执行。每个实现版本各跑一次，报告中的调用次数包含一次构建内的工具反馈和修正。

| 版本 | 尝试轮次 | 模型调用 | 输入 / 输出 Token | 结果 |
| --- | ---: | ---: | ---: | --- |
| [53c52cf](https://github.com/qinains/AtomsDev/commit/53c52cf) 分段读取与早期批次折叠 | 10 | 31 | 123,302 / 12,719 | 首个具名按钮点击超时 |
| [c708c57](https://github.com/qinains/AtomsDev/commit/c708c57) 12k 小项目快照 | 8 | 26 | 124,639 / 10,731 | 第 8 轮预算耗尽，未进入终态验收 |
| [396f78a](https://github.com/qinains/AtomsDev/commit/396f78a) 24k 首次快照、最后一次只提供保存工具 | 10 | 10 | 57,709 / 14,529 | 找零断言超时，检查候选源码发现局部变量遮蔽了共享金额 |
| [444ffa9](https://github.com/qinains/AtomsDev/commit/444ffa9) 补充共享状态约束 | 10 | 10 | 52,884 / 10,234 | 首个具名按钮点击超时；商品名称与价格拼成了按钮名称 |
| [cdf5727](https://github.com/qinains/AtomsDev/commit/cdf5727) 保存时检查明确指定的按钮名 | 10 | 15 | 69,958 / 13,024 | **通过**，38.64 秒。修改单价、叠加服务、会员整单减免、找零联动和重置均通过 |

最后一版与本组首次完成十轮的版本相比，输入 Token 少 **43.3%**，输出增加 305 Token。最低输入用量的版本没有通过交互检查，不能仅按成本选择方案。五个不同版本各一次不是同一版本的通过率，也不能据此推算账单降幅。模型输出有随机性，需要更多同版本重复样本；没有把第 8 轮中断的一次当作同等完成量。

复跑命令（先准备服务器侧模型配置，去掉 `--live` 可预览任务数；使用新的输出名）：

```bash
AI_PROVIDERS_FILE=deploy/providers.deepseek.json npm run eval:ai -- --suite product --case memory --provider deepseek-responses --max-tasks 10 --live --out memory-check
```

评测结果中的 `context[].usage` 仅统计模型上报了用量的调用；`reads` 仅记录 `read_files` 的文件、偏移和实际读取长度。首轮小项目快照标为 `prefill`，主机自动折叠标为 `compact`，与模型自主检索分开。预算续执行不靠真实模型碰巧耗尽来测，另用[网关回归](../server/http/checkpoints.test.ts)和[浏览器回归](../scripts/budget-resume.test.mjs)固定复现。

## 首次产品实测明细

版本 [e5dfe35](https://github.com/qinains/AtomsDev/commit/e5dfe35)，`deepseek-flash`，Responses 协议。真实推理、每题一次、15 次 Agent 任务，不启用额外修复。**4/6 题通过，2 题失败，0 项环境异常**。[逐题原始报告](evidence/product-responses-v1.json)包含用量、浏览器版本和评测集指纹。

| 场景 | 结果 | 用时 | 观察 |
| --- | --- | ---: | --- |
| 冥想手机网页 | 未通过 | 19.79 s | [首屏](evidence/meditation-1-initial.png)可见计时器和控件，但浏览器记录到运行时错误。可见页面不等于计时逻辑可用。 |
| 个人记账 | 通过 | 13.68 s | 三笔收支、负余额、删除与两次重载均正确。 |
| Excel 看板 | 通过 | 5.88 s | 切换两个门店、恢复全量后，商品明细和汇总一致。 |
| 截图生成 | 通过 | 5.58 s | 文案、位置、预约和取消均通过；插画和间距有差异，见下图。 |
| 连续十轮修改 | 未通过 | 46.23 s | 完成十轮生成，终态交互断言未通过。[首屏](evidence/memory-1-initial.png)仍显示会员整单减 4 元，不能仅凭失败断定模型忘记了该约束。 |
| 修复既有应用 | 通过 | 3.43 s | 初始源码触发运行时错误。模型修复后，普通整理和去重均可用。 |

| 给模型的 PNG | 生成应用首屏 |
| --- | --- |
| ![参考卡片](evidence/vision-1-reference.png) | ![模型生成的卡片](evidence/vision-1-initial.png) |

两图视口分别是 900×460 和 1100×800。横向构图与活动信息保留，山形、按钮颜色和边距不同。自动检查不评价审美，亦不替代人工判断。

总输入 104,800、总输出 30,753 Token。P50 为 5.88 秒，P95 为 46.23 秒；其中十轮题单独消耗 90,752 个输入 Token。时间按**场景**而非单次推理统计。失败报告只保留分类，没有足够证据定位具体的出错代码行。这个样本适合作为复跑起点，不代表模型的总体成功率。

复用仓库基线（已在本机运行过上述评测的用户可直接用自己的报告名）：

```bash
mkdir -p .local/evals
cp -n docs/evidence/product-responses-v1.json .local/evals/published-v1.json
# 下一次真实生成会产生费用；保持题目、协议与测量方式一致
AI_PROVIDERS_FILE=deploy/providers.deepseek.json npm run eval:ai -- \
  --suite product --provider deepseek-responses --live --out next-v1 --evidence
# 即使上一步有产品断言失败，仍应对比两个完整报告
npm run eval:compare -- published-v1 next-v1
```

测量脚本和题目都参与指纹计算。新旧签名不同时应在相同版本下重建基线，不要手动改报告指纹。本次加入持久化重载后，旧版基础三题报告也不能直接和新版报告混比。

## 建立与复查基线

在本机环境或 `.env` 配置[服务端模型凭据](providers.md)，不要传给浏览器。命令直接调用本地 Agent，使用与站点相同的模型适配器、工具、历史和静态校验，**不通过公开站点，也不使用站点的 IP 配额**。无需启动 Web 服务。默认 `smoke` 每一轮为三个独立场景、四次 Agent 任务，一次任务可能调用模型多次。默认每题 1 次，最多 5 次；`--repair` 开启后只对浏览器未通过的样本额外修复一次，基础三题一轮最多 7 次任务。

```bash
# 两次测量分别运行，中间才切换模型版本或更新 Agent。会消耗模型额度。
npm run eval:ai -- --live --repeat 3 --out baseline
npm run eval:ai -- --live --repeat 3 --out candidate

# 只读本地报告，不调用模型
npm run eval:compare -- baseline candidate
```

- 报告写入 `.local/evals/<名字>.json`，不会覆盖旧基线，默认不进 Git。可指定 `--provider <配置 ID>`。不传 `--live` 不推理。切换协议时也要记录所用配置，不能把适配器的差异归因于模型本身。
- [运行器](../scripts/eval/runner.mjs)用生产渲染器生成预览，每次检查都使用新 Chromium 上下文、无同源权限的 iframe 和空存储。页面外部请求被拦截。多轮用例向下一轮传递上一轮文件与工作集。与产品「目标」不同，这里的题目和检查由开发者固定，不允许被测模型自行删减。
- **首轮通过**指按题目要求完成全部对话轮次后，不需要额外的浏览器反馈修复，Agent 内部的工具循环包含在内。开启修复会改变评测集标识；不能拿它和关闭修复的报告直接比较。计时包含生成和浏览器检查；Token 按供应商上报的 usage 汇总，整次任务没有上报时显示未知，不是账单金额。
- **单次运行**退出码：0 全通过，1 存在有效失败，2 有服务或环境异常。**对比**退出码：0 未见逐题下降，1 某题通过次数下降，2 不可比。两份报告需评测集指纹、题目集合、轮数和逐题轮次相符。命令行参数和启动错误另按异常处理。
- **超时要看发生在哪一步**。候选已加载、浏览器正常，但等待按钮或预期文本超时，计为 `fail / interaction`；候选脚本报错优先记为 `fail / runtime`。模型任务耗尽内部预算是 `fail / budget`。服务故障、外层任务超时或浏览器环境异常计为 `error`，不纳入有效通过率，存在 `error` 时不给退化结论。详见[运行器](../scripts/eval/runner.mjs)。
- 报告只留版本信息、模型、协议、工具名、每题轮次、失败类别、时延和用量等，不保存密钥、请求头、生成源码或上游原始错误。看 `runs` 判断是交互错、运行时错误、工具协议或静态校验失败。要复核具体交互，可把对应提示放回工作室重现；模型输出不保证逐字相同。

## 怎样判断能力偏移

1. **按变量分组**。监测供应商同一模型别名时固定代码、模型协议、工具配置、题集、轮数和浏览器。升级 Agent 时则固定模型与协议。只换一项；记录供应商实际快照版本（若有），不要把别名当成快照。对比器会提示版本、协议、浏览器或工具变化。
2. **逐题判定**。[评分器](../scripts/eval/score.mjs)不会让另一题的进步抵消退化。某题通过次数下降即触发复查，首轮通过率下降、依赖更多修复、延迟或用量变化会提示。关注 P50、P95 和有效样本数，不把 6 个样本的 P95 当成服务承诺。
3. **分清信号与结论**。先排除网络、接口及断言问题，复跑下降题和对照组；扩充同类变体和保留集，积累足够样本后再估算不确定性。少数重复只能当冒烟告警，不能证明系统性漂移。真实缺陷复现后，先固化为离线回归用例，再改提示、工具或适配器。不要根据单次结果自动切换生产模型。
4. **下一批用例**：优先补 React / Expo 的目标与依赖限制、多份附件冲突和更长对话的约束保留。视觉质量与信息层级另做隐去模型名称的人工 A/B 对比；即使引入模型裁判，也先用人工样本校准，不让主观分数覆盖交互失败。

## 结构化项目规则：十轮修改

[f80cb65 真实模型记录](evidence/memory-trace-f80cb65.json)：默认 DeepSeek Flash Chat，洗衣店计价题，连续 10 个生成任务，15 次模型调用，输入 100,774、输出 16,506 Token。总用时 42.89 秒，未开启额外修复。最终浏览器断言通过，包括第七轮调价、第九轮会员整单减 4 元、第十轮找零与清空。

十轮均记录到一条项目规则。报告只保存规则数，不保存键值；首轮也一直留在工作集，不能据此认定会员优惠仅靠规则恢复。另用[确定性用例](../server/agent/rules.test.ts)验证原始轮次被裁剪后仍将规则送入上下文，以及更新、移除、恢复与断点续作。单次终态通过不能证明中间每一版正确或长期成功率提高。

复跑命令（真实调用，换一个未用过的输出名）：`npm run eval:ai -- --live --suite product --case memory --max-tasks 10 --out memory-check`。

## 交付检查和重复读取保护：改动前后抽测

同一默认 DeepSeek Flash Chat、相同三题，各运行一轮，均未开启额外修复。每轮四个生成任务、五次模型调用。

| 版本 | 通过 | P50 / P95 | 输入 / 输出 Token |
|---|---:|---:|---:|
| [改动前 4ee75b0](evidence/gate-before-4ee75b0.json) | 3/3 | 6.45 / 9.31 秒 | 13,902 / 8,082 |
| [改动后 c8a75d1](evidence/gate-after-c8a75d1.json) | 3/3 | 10.10 / 10.83 秒 | 13,933 / 9,415 |

没有观察到功能退化，但改动后耗时和输出量增加。两轮都没有触发连续三次相同读取，不能把耗时差异归因于保护机制，也不能声称平均成本降低。[固定重复读取用例](../server/agent/agent.test.ts)中，原来耗尽 7 次调用的路径在第 3 次调用后暂停，实际执行了 2 次读取；这不是正常任务的平均收益。分享确认由[浏览器用例](../scripts/goal.test.mjs)单独验证。

## 默认 Chat 实测

[逐轮报告](evidence/chat-smoke-r3.json) · [题目与断言](../scripts/eval/cases.mjs)。按线上默认的 `deepseek` 配置（`deepseek-flash`，Chat Completions）在本机直连供应商，Agent 基线 `8794846`，Chromium 156。每题 3 次，未开启额外修复，12 次 Agent 任务构成 9 个场景。结果不是线上可用率，也不是下方历史题集的同版本对照。

| 场景 | 通过 | 实际操作 |
| --- | ---: | --- |
| 计数器 | 3/3 | 连续累加、清零、再次累加 |
| 购物清单 | 3/3 | 添加两件商品，先移除第一件，核对第二件仍在，再删除第二件 |
| 公交卡改版 | 3/3 | 首版买票，第二轮追加充值，交替操作后核对余额 |

本组 **9/9**，场景中位耗时 6.17 秒，P95 9.79 秒；输入 31,108、输出 22,312 Token。另一次尝试在 Edge 159 的评测空页面挂载阶段异常退出，固定 HTML 也可复现，未进入交互断言；不与上述 Chromium 完整复跑混合计分。三题是基本路径抽测，不能外推至复杂任务。六题产品集和长任务的失败记录单独保留。

```bash
# 仅在有模型额度时运行，输出名必须未使用
AI_PROVIDERS_FILE=deploy/providers.deepseek.json npm run eval:ai -- --provider deepseek --suite smoke --repeat 3 --max-tasks 12 --live --out chat-candidate
```

## 基础三题的历史抽测

工作室版本 `3630a98`，同一 `deepseek-flash`，不同适配器，三题各两轮，未启用额外修复。无基础设施错误。

| 协议 | 计数器 | 清单 | 多轮改版 | 共通过 | P50 / P95 | 输入 / 输出 Token |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chat Completions | 2/2 | 1/2 | 1/2 | 4/6 | 4.98 / 14.89 秒 | 37396 / 16899 |
| Responses | 2/2 | 2/2 | 2/2 | 6/6 | 5.15 / 11.58 秒 | 19844 / 14600 |

Chat 的失败分别是清单交互断言和多轮任务代码校验。这里比较的是两条完整调用路径，不是不同模型的排名，也不是同一协议跨时间的漂移结论。
