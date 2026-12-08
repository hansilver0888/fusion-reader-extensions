# 禁漫天堂 v1.4.0

协议参考 [Aidoku 的 zh.jmcomic](https://github.com/Aidoku-Community/sources/tree/main/sources/zh.jmcomic)（v3）。

## v1.4.0：评论

站点每个**作品**有一个评论串（不是每章一个）：

```
GET /forum?mode=manhua&aid=<albumId>&page=<n>
-> { list: [ { CID, nickname, username, content, addtime, likes, parent_CID, photo } ], total }
```

| 字段 | 处理 |
| --- | --- |
| `content` | HTML，去掉标签与内联样式，保留换行和图片 URL |
| `nickname` / `username` | 优先昵称，为空回退账号名，再为空显示「匿名读者」 |
| `addtime` | 已是可读日期（如 `Dec 08, 2026`），直接使用 |
| `parent_CID` | 非 0 表示回复，正文前加「回复 #父ID」 |
| `likes` | 作为 `liked` 返回 |
| `photo` | 头像文件名，未使用 |

每页 10 条，`hasMore` 按固定页大小计算（`page * 10 < total`），短尾页不会误报还有更多。

插件声明 `@comments work`（作品级）。嵌套回复请求（带 `parentId`）直接返回空、不消耗网络——该接口把回复内联在同一次响应里。

实测：作品 1114751 共 5000 条，每页 10 条，翻页正常。

## v1.3.0：消除卡顿 + 排行频道


### 卡顿的真正来源

上一版把 AES 提速 25 倍后不再闪退，但仍会「转圈后卡 1 秒」。逐段测量后定位到**冷启动的串行网络往返**，不是计算：

| 阶段 | 旧 | 新 |
| --- | --- | --- |
| 域名刷新（3 个源） | 串行，等最慢的 **646ms** | 并行，**首个成功即用**（141ms） |
| 镜像 `/setting` 探测（4 个域名） | 串行 | 并行，首个成功即用 |
| 列表请求 | 在两者之后 | 在两者之后 |

**冷启动 1860ms → 953ms**。

关键改动是「首个成功即用」而不是 `Promise.all`：三个刷新源分别是 136ms / 179ms / 331ms，`Promise.all` 要等最慢的，白白多等 200ms。`Promise.any` 是 ES2021 且嵌入式引擎不保证有，所以手写了一个 `firstSuccess()`。

### 阻塞时间实测

用同一线程上的 10ms 定时器测量事件循环被占用的最长时间：

| 操作 | 总耗时 | 最长阻塞 | 期间心跳 |
| --- | --- | --- | --- |
| `channels` | 0ms | 0ms | 0 |
| `latest`（冷） | 1027ms | **23ms** | 65 |
| `latest`（热） | 444ms | **17ms** | 29 |
| `detail` | 284ms | **18ms** | 19 |
| `watch` | 400ms | **16ms** | 25 |

**最长阻塞 23ms**（v1.2.0 是 1200ms+），期间事件循环正常轮转 65 次。剩下的耗时是网络等待，会显示加载圈但界面不冻结。

### 新增排行频道

站点实际支持的排名参数（实测）：

| 参数 | 内容 | 判定 |
| --- | --- | --- |
| `mv_w` | 本週排行 | 独立数据 ✔ |
| `mv_m` | 本月排行 | 独立数据 ✔ |
| `mv` | 總排名 | 独立数据 ✔ |
| `mr` | 最近更新 | 最新上架 |

**日榜不存在**：`mv_d`、`mv_1`、`mv_7`、`mv_30`、`mv_day`、`mv_week`、`mv_month`、`daily`、`weekly`、`monthly`、`dw`、`dm` 等 15 个 token 全部回退成 `mr`（返回的 id 列表与「最近更新」完全一致）。`mv_t` 不稳定，有时与 `mr` 相同，未采用。

所以频道是：

```
本週排行 / 本月排行 / 最近更新（本日） / 最多愛心 / 最多圖片 / 總排名
+ 27 个分类
= 33 个频道
```

「最近更新（本日）」标注了它的真实含义，没有伪装成排行。

## v1.2.0 修复：加载后卡死 / 闪退

- AES 的 `InvMixColumns` 改用 4 张预计算查找表（9/11/13/14 四个乘数），单次解密 **412ms → 15ms**
- `watch()` 记住不给图的镜像，后续章节跳过轮换
- `apiOn()` 每次操作 8 次调用预算，超出即停止
- `detail()` 章节上限 2000 条

## v1.1.0 修复：插件整体失效

`md5` 与 `aesEcbDecrypt` 两个核心方法缺失，一调用就抛 `TypeError`。已补纯 JS 实现（QuickJS 无 crypto），对照 node crypto 验证。

AES-256 密钥：`md5(ts + "185Hcomic3PAPP7R")` 的 32 个 ASCII 字符。

## 站点结构

| 环节 | 做法 |
| --- | --- |
| 域名 | `tos-*.bytepluses.com/newsvr-2025.txt`（3 个源并行，AES 解密得 `Server`） |
| 签名 | `token = md5(ts + "18comicAPPContent")`，`tokenparam = "ts,2.0.16"` |
| 响应 | base64 → `aes-256-ecb` |
| 列表 | `/categories/filter?o=&c=&page=` |
| 详情 | `/album?id=`，**`series` 数组本身就是章节**（`{id,name,sort}`） |
| 章节 | `/chapter?id=` → `images` 文件名数组 |
| 图片 | `<cdn>/media/photos/<chapterId>/<filename>` |

## 验证

离线 24 项（`tests/jmcomic_test.mjs`）：md5 向量、AES-256 往返、33 频道与 key 唯一性、排行 token 拼装、series 解析排序、单章降级、图片 URL、镜像记忆、付费提示、调用预算、预算重置、章节上限、地址校验、评论 HTML 清理与分页、嵌套请求短路、评论图片、非法 ID 与页码。

联网实测：33 频道、80 条/页、三排行返回不同内容、阅读 92/82/73 张图。

## 复测

```sh
node --test tests/jmcomic_test.mjs
python tools/build_repository.py
```
