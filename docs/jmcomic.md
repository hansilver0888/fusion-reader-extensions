# 禁漫天堂 v1.1.0

协议参考 [Aidoku 的 zh.jmcomic](https://github.com/Aidoku-Community/sources/tree/main/sources/zh.jmcomic)（v3，`minAppVersion 0.8.3`）。

## v1.1.0 修复：插件整体失效

**根因不是站点改版**，而是插件里 `md5` 和 `aesEcbDecrypt` 两个核心方法**根本没有定义**——接口签名和响应解密都靠它们，一调用就抛 `TypeError`，整个源直接不可用。

补上两个方法（QuickJS 无 crypto，纯 JS 实现）：

| 方法 | 用途 | 验证 |
| --- | --- | --- |
| `md5` | `token = md5(ts + secret)` 请求签名 | 对照 node crypto，6 组（含空串、中文）全等 |
| `aesEcbDecrypt` | AES-256-ECB 解密响应 | 对照 node `aes-256-ecb`，5 组随机密钥/明文全等 |

AES-256 密钥派生与 aidoku 一致：`key = md5(ts + "185Hcomic3PAPP7R")` 的 32 个 ASCII 字符。

## 同时修掉的问题

**① 部分镜像不返回图片**

实测同一章节在不同镜像上的返回：

| 镜像 | 图片数 |
| --- | --- |
| `www.cdnutc.cc` | **92** |
| `www.cdnutc.club` | **0** |
| `www.cdngwc.net` | **92** |

`cdnutc.club` 返回的是合法信封但 `images: []`。现在 `watch()` 遇到空图会**换下一个镜像重试**（最多 3 个），全部为空才报错。

**② 图片名过滤太松**

原正则 `^[^/?#]+\.(jpg|png|webp|gif)$` 会放过带空格的文件名，拼出无效 URL。收紧为 `^[A-Za-z0-9._-]+\.(…)$`。

**③ 接口偶发空响应**

`apiOn` 加一次重试（换新时间戳），超时 8s → 15s。

**④ 空章节的错误提示**

区分「需要购买」与「已下架/需登录」：读 album 的 `price`/`purchased` 字段，付费时提示售价。

## 新增：分类系统（对齐 aidoku）

aidoku v3 的 `res/filters.json` 有排序、分类、标签三组过滤。聚阅本体只支持**频道（channel）**，所以按 aidoku 的 `listings` 设计成 31 个频道：

**排序（4 个）**

| 频道 | 参数 |
| --- | --- |
| 最近更新 | `o=mr` |
| 最多愛心 | `o=tf` |
| 最多圖片 | `o=mp` |
| 總排名 | `o=mv` |

**分类（27 个）**，取自 aidoku 的 category ids：

```
同人、同人／漢化、同人／日語、同人／CG圖集、同人／禁漫上色、
單本、單本／漢化、單本／日語、單本／青年漫、單本／禁漫上色、
短篇、短篇／漢化、短篇／日語、短篇／禁漫上色、
其他類、其他類／其他漫畫、其他類／3D、其他類／角色扮演、
韓漫、韓漫／漢化、
English Manga、English／IRODORI、English／FAKKU、English／18scan、
English／Manhwa、English／Comic、English／Other
```

频道 key 形如 `mr|`（排序）、`mr|doujin`（分类），`latest()` 据此拼 `/categories/filter?o=&c=&page=`。

实测各分类返回不同内容：韓漫 → 寶石魔女、English → Cindy halloween、同人 → 強化警察。

## 站点结构

| 环节 | 做法 |
| --- | --- |
| 域名 | 从 `tos-*.bytepluses.com/newsvr-2025.txt` 取，AES 解密得到 `Server` 列表（实测 4 个） |
| 请求签名 | `token = md5(ts + "18comicAPPContent")`，`tokenparam = "ts,2.0.16"` |
| 响应 | `data` 为 base64 密文，`aes-256-ecb` 解密，`key = md5(ts + "185Hcomic3PAPP7R")` |
| 列表 | `/categories/filter?o=&c=&page=` |
| 搜索 | `/search?search_query=&o=&page=` |
| 详情 | `/album?id=`，**`series` 数组本身就是章节**（每项 `{id,name,sort}`） |
| 章节 | `/chapter?id=` → `images` 文件名数组 |
| 图片 | `<cdn>/media/photos/<chapterId>/<filename>` |

关于 `series`：aidoku 的 `take_chapters` 直接把 `series` 当章节列表（`key` = series 的 `id`），不是「分组 → 章节」的嵌套结构。早期插件按嵌套解析，所以章节数恒为 0。

## 验证

离线 12 项（`tests/jmcomic_test.mjs`）：md5 向量、AES-256 往返、坏密文拒绝、31 个频道与 key 唯一性、`latest` 请求拼装、series 解析与排序、单章降级、图片 URL 拼装、镜像回退、付费提示、地址校验。

联网实测：

```
频道 31 个（4 排序 + 27 分类）
列表 80 条/页
详情：夏天的糖度 4 章
阅读：73 张图（镜像回退生效）
```

## 复测

```sh
node --test tests/jmcomic_test.mjs
python tools/build_repository.py
```

离线测试用原创占位数据与本地生成的密文，仓库不保存真实页面、cookie 或图片地址。
