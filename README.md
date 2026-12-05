# 保险录入助手（网页版）

Québec 保险客户信息录入工具的纯静态网页版：驾照拍照识别、VIN 解码、房产评估卷
本地索引查询、车辆保险风险评估与保费粗估。**全部处理在本机浏览器完成**，
客户数据不上传任何服务器（唯一的对外请求是 VIN 解码调用 NHTSA vPIC 公共接口）。

A static web version of a Québec insurance intake assistant: licence photo OCR,
VIN decoding, local roll-index property lookup, and vehicle-insurance risk
evaluation. Everything runs locally in the browser; the only outbound request
is VIN decoding to the public NHTSA vPIC API.

## 部署（GitHub Pages）

1. 把本目录全部文件传到一个 GitHub 仓库（保持目录结构，`index.html` 在根目录）。
2. 仓库 Settings → Pages → Build and deployment → Source 选
   “Deploy from a branch”，分支选 `main`、目录选 `/ (root)`，保存。
3. 一两分钟后用 Pages 给出的网址打开即可。电脑、iPhone、iPad 浏览器都能用，
   iPhone 上可用「添加到主屏幕」当 App 用。

## 数据

- **评估库**：`eval-data.json`（IBC 车型风险表 + 蒙tréal 盗窃统计）已随附。
  页面每次打开会同源读取它，比浏览器里的存档新就自动换上——更新评估库
  只需替换这个文件再推送。重新生成：用配套的 `insurance_db.py` 生成
  `insurance-db.json` 后运行 `build_web.py`。
- **房产 / 邮编索引包**：体积大，不放仓库。在界面「房产」页用
  「导入索引包」选择 `.pack` 或 `qc-packs.zip` 文件导入，数据存浏览器
  IndexedDB，导入一次长期可用（换浏览器/清缓存需重新导入）。
- **案件数据**：存在浏览器 localStorage（本机），驾照号不进存档。

## 与扩展/油猴版的区别

- 没有「网站补全（业主/地块）」：普通网页受浏览器同源策略限制，不能驱动
  其他网站，该功能只在扩展版可用；网页版里业主/地块号手动填写。
- 评估库不在页面内在线生成（IBC 不允许跨域抓取），改由 `eval-data.json`
  数据包供数，效果相同。
