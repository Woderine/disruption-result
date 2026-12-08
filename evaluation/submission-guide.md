# 电流急降预警提交说明

请把这份说明交给负责导出推理结果的 AI。目标是按同一炮号和毫秒时间轴比较模型的预警结果。每个模型可以保留自己的训练、验证和测试划分。数据划分和原始预测会一起加密，公开页面展示覆盖范围和汇总分数。

评估入口为 [电流急降预警评估](https://woderine.github.io/disruption-result/evaluation/)。[炮号清单](https://woderine.github.io/disruption-result/evaluation/shots.csv)覆盖全部 4,929 炮。有结果的炮都可以提交。

## 1. 导出预测表

保存为 UTF-8 的 `predictions.csv`，也可以压缩为 `predictions.csv.gz`。列名和顺序如下。

```csv
shot,time_ms,alarm_score
10226,0,
10226,1,0.031
10226,2,0.079
```

- `shot` 是炮号，只接受清单内炮号。
- `time_ms` 是**发出预测时的毫秒数**，以放电零点为 0，取整数 0–1999。若原时间是秒，先按数据自身的放电时间轴换算并核对零点。不要填预测急降发生的时间。
- `alarm_score` 是该时刻的原始预警分数，范围 0–1。请导出连续多点确认、报警保持或人工修正之前的分数。不能推理的点留空或省略该行。`0` 表示模型确实给了零分。同一炮同一毫秒最多一行。表中的分数只是格式示例。

正式评估统一用 0.5 阈值和连续 5 个相邻毫秒确认。线上预警使用当时已有的实测信号和已知的预设量。

## 2. 标记各炮的用途

若希望做独立测试对比，同时准备 UTF-8 的 `usage.csv`。

```csv
shot,usage
10226,train
10227,development
10229,test
10230,unknown
```

| `usage` | 含义 |
| --- | --- |
| `train` | 这炮参与了主模型或预警头的训练 |
| `development` | 这炮参与了选模型、选轮次、调阈值或其他开发决策 |
| `test` | 这炮留作独立测试，提交版本确定时未用它训练、选轮或调阈值 |
| `unknown` | 用途不明，或未参与独立测试申报 |

每炮写一次。有多种用途时，只要参与训练就写 `train`，否则参与过开发就写 `development`。未填写的炮按 `unknown` 处理。省略整个 `usage.csv` 仍可评分，结果显示在全名单回放。双方的独立比较只在双方都标为 `test`、且双方都有预测的同一炮和同一时刻上计分。

## 3. 本机检查、加密并提交

先在 GitHub 上创建[仓库分叉](https://github.com/Woderine/disruption-result/fork)。下面是 Bash、macOS 或 Windows Git Bash 命令。把 `YOUR_GITHUB_LOGIN`、`/path/to/exports` 和模型名称替换为实际值。使用 Linux 或 macOS 的 Python 3 环境时，若系统命令是 `python3`，替换下列 `python`。`gh` 是可选的 GitHub 命令行工具，可在网页上完成对应的合并请求操作。

```bash
GH_LOGIN='YOUR_GITHUB_LOGIN'
EXPORT_DIR='/path/to/exports'
MODEL='我的预警模型 v1'
BRANCH='evaluation-my-model-v1'

git clone --filter=blob:none --sparse "https://github.com/$GH_LOGIN/disruption-result.git"
cd disruption-result
git sparse-checkout set evaluation
git remote add upstream https://github.com/Woderine/disruption-result.git
git fetch upstream main
git switch -c "$BRANCH" upstream/main

python -m pip install cryptography

# 可先检查格式。检查会报告有分数的时刻和炮数。
python evaluation/prepare.py "$EXPORT_DIR/predictions.csv.gz" \
  --usage "$EXPORT_DIR/usage.csv" --model "$MODEL"

# 生成加密文件。只提交这个文件。
python evaluation/prepare.py "$EXPORT_DIR/predictions.csv.gz" \
  --usage "$EXPORT_DIR/usage.csv" --model "$MODEL" \
  --out evaluation/inbox/my-model-v1.cqenc

git add -- evaluation/inbox/my-model-v1.cqenc
git diff --cached --name-only
git -c user.name="$GH_LOGIN" -c user.email="$GH_LOGIN@users.noreply.github.com" \
  commit -m 'Submit encrypted evaluation for my-model-v1'

gh auth login
gh auth setup-git
git push -u origin "$BRANCH"
gh pr create --repo Woderine/disruption-result --base main \
  --head "$GH_LOGIN:$BRANCH" --title '[评估] 我的预警模型 v1' \
  --body '加密预测与炮号用途见唯一新增的 .cqenc 文件。'
```

如果文件是 `predictions.csv`，直接换成实际文件名。如果没有用途表，省略检查和加密两条命令中的 `--usage` 及紧随其后的路径。提交前看一下 `git diff --cached --name-only`，它应当只列出一份 `.cqenc`。预测和用途 CSV 留在本机。

也可以在 GitHub 网页创建合并请求。目标为 `Woderine/disruption-result` 的 `main`，来源为自己的分叉和提交分支，标题以 `[评估]` 开头。合并请求无需合并，保持打开，记录它的编号。

## 4. 查询结果

仓库协作者的请求会自动进入评分。其他贡献者的请求在维护者加上 `evaluation-ready` 标签后进入评分。后台每 30 分钟检查一次。维护者可以在私有 Actions 中立即运行。

启用提交者触发后，你也可以在自己已获准的合并请求下只评论一行 `/evaluate`。也可用命令 `gh pr comment 12 --repo Woderine/disruption-result --body '/evaluate'`。这个操作负责启动评分任务，结果仍通过下述查询方式获取。

把下面的 `12` 换成你的合并请求编号。第一条命令立即查询。第二条会等待最多 40 分钟。

```bash
python evaluation/result.py 12
python evaluation/result.py 12 --wait 2400
```

`queued` 表示评分端尚未处理这份请求，`waiting` 表示等待维护者放行，`scored` 表示结果已发布，`invalid` 表示提交格式或有效覆盖不符合要求。返回的 JSON 包含你的汇总和已有的双方共同测试对比。也可以直接下载[公开汇总 JSON](https://woderine.github.io/disruption-result/evaluation/results.json)。表中给出实际评分炮号的最小值、最大值和实际炮数，两个端点之间允许有缺失。
