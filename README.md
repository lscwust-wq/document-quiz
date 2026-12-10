# 文档刷题（Document Quiz）

纯前端本地刷题网站：在浏览器内直接导入多个 Word（`.doc` / `.docx`）、Excel（`.xlsx` / `.xls`）或文字型 PDF 题库，练习单选、多选、判断和填空题。所有题库、解析与学习记录均保留在当前浏览器本地，文件不上传服务器。

## 项目结构

```text
.
├── dist/
│   ├── index.html          # 生产站点单文件源码（后续直接修改此文件）
│   └── _headers            # Cloudflare Pages 响应头与缓存策略
├── tests/                  # 12 套自动化回归测试（Node.js + fake-indexeddb）
│   └── run-all.js          # 统一测试入口
├── docs/
│   └── fill-design-brief.md
├── .github/workflows/
│   └── deploy.yml          # GitHub Actions：PR/Push 先测后发到 Cloudflare Pages
└── package.json
```

## 本地预览与测试

- **本地预览**（无需安装 Node.js）：
  ```bash
  python3 -m http.server 8788 --directory dist
  ```
  浏览器访问 `http://localhost:8788`。

- **运行全量回归测试**（需 Node.js >= 20）：
  ```bash
  npm install
  npm test
  ```

## GitHub Actions + Cloudflare Pages 免费自动部署（$0/月）

每次推送代码到 `main` 分支后，GitHub Actions 会自动：
1. 安装 `fake-indexeddb` 并运行全量 12 套回归测试；
2. 全部测试通过后，自动检查/创建 Cloudflare Pages 项目并将 `dist/` 发布上线。

### 首次配置（只需做一次）

1. **获取 Cloudflare 凭证**
   - 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/)；
   - 复制右侧或 URL 中的 **Account ID**；
   - 前往 **My Profile → API Tokens → Create Token → Create Custom Token**，添加权限：
     - `Account` → `Cloudflare Pages` → `Edit`
   - 生成并复制该 **API Token**。

2. **在 GitHub 仓库配置 Secrets**
   打开 GitHub 仓库的 **Settings → Secrets and variables → Actions**：
   - 在 **Secrets** 中新增：
     - `CLOUDFLARE_API_TOKEN`：上一步生成的 API Token
     - `CLOUDFLARE_ACCOUNT_ID`：你的 Cloudflare Account ID
   - （可选）在 **Variables** 中新增 `CF_PAGES_PROJECT` 自定义项目名（默认 `document-quiz`）。

3. **后续日常更新流程**
   ```bash
   # 修改 dist/index.html 后：
   git add dist/index.html
   git commit -m "feat: 更新刷题功能"
   git push origin main
   ```
   推送后约 30–60 秒即可在 `https://<项目名>.pages.dev` 看到最新版本（也可在 Cloudflare Pages 控制台免费绑定自定义域名）。
