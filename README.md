# fb-xingxiao-wang

FB 粉專跳舞帶貨影片自動流程：挑蝦皮商品 → 生成 AI 跳舞影片 → 預覽 → 確認後才發文。

金鑰和網址全部放在 GitHub「Settings → Secrets and variables → Actions」，程式碼裡沒有：

| 名稱 | 用途 |
|---|---|
| `SHOPEE_APP_ID`、`SHOPEE_SECRET` | 蝦皮分潤 Open API |
| `LEO_API_URL`、`LEO_PROXY_API_KEY` | 影片生成 API 的網址與金鑰 |
| `FB_PAGE_TOKEN` | FB 粉專存取權杖 |

執行結果（商品、連結、文案、影片）用 `keys/results_public.pem` 加密後存在 `data` 分支，只有持有私鑰的人能打開；Actions 紀錄只印狀態。

流程（都在 Actions 分頁手動執行）：

1. **檢查權杖與挑商品**：只讀取，不發文。
2. **生成影片**：預設只預覽（影片與截圖），不碰 FB。
3. **發文到粉專**：只在確認影片和完整文案後手動執行。

影片人物皆為 AI 生成的虛構成年人物；貼文附 AI 生成說明與分潤揭露。
