# 禁漫天堂 v1.2.0

协议参考 [Aidoku 的 zh.jmcomic](https://github.com/Aidoku-Community/sources/tree/main/sources/zh.jmcomic)（v3，`minAppVersion 0.8.3`）。

## v1.2.0 修复：加载后卡死 / 闪退

v1.1.0 能加载出列表，但继续操作会让软件卡住一段时间甚至闪退。原因是**所有计算都在宿主线程上同步执行**，且循环没有上限。

### ① AES 解密慢 25 倍（主因）

`InvMixColumns` 用移位异或的循环做有限域乘法，每个字节循环 8 次。解密一个 27KB 的列表响应实测：

| 实现 | 单次解密 |
| --- | --- |
| 循环乘法（v1.1.0） | **412 ms** |
| 查表（v1.2.0） | **15 ms** |

`watch()` 的镜像轮换最多做 3 次完整解密，旧实现合计 **1215 ms** 纯计算，期间界面完全无响应。

修法：`InvMixColumns` 只用 9、11、13、14 四个乘数，预计算四张 256 字节查找表（加载时一次算完）。

### ② 循环没有上限

三处无界：

| 位置 | 旧行为 | 现在 |
| --- | --- | --- |
| `watch()` 镜像轮换 | 每读一章都从头轮换 | 记住不给图的镜像，后续章节直接跳过 |
| `apiOn()` 重试 | 上层可无限调用 | 每次操作有 8 次调用预算，超出即报错停止 |
| `detail()` 章节列表 | 全量返回 | 上限 2000 条（保留最新部分） |

预算按「一次操作」计算：`latest` / `search` / `detail` / `watch` 各自开始新预算，一次慢速列表不会拖累后续读取。

### ③ 实测耗时

连续 9 次调用（5 页列表 + 4 章阅读），预热后：

```
latest p1..p5   491–1132 ms   每页 1 次请求
watch (首章)     1327 ms      含镜像轮换
watch (后续)     320–428 ms   镜像已记住，1 次请求
```

**没有累积退化**，最慢单次 1.3 秒，且这些时间是网络等待而非阻塞计算。

## v1.1.0 修复：插件整体失效

插件里 `md5` 和 `aesEcbDecrypt` 两个核心方法**根本没有定义**，一调用就抛 `TypeError`。已补上纯 JS 实现：

| 方法 | 用途 | 验证 |
| --- | --- | --- |
| `md5` | `token = md5(ts + secret)` 签名 | 对照 node crypto，6 组全等 |
| `aesEcbDecrypt` | AES-256-ECB 解密响应 | 对照 node `aes-256-ecb`，多组全等 |

AES-256 密钥派生：`key = md5(ts + "185Hcomic3PAPP7R")` 的 32 个 ASCII 字符。

同时修掉：部分镜像返回 `images: []`（`cdnutc.club` 为 0，`cdnutc.cc` 为 92）、图片名过滤过松、接口偶发空响应。

## 分类系统（对齐 aidoku）

按 aidoku v3 的 `res/filters.json` 做成 **31 个频道**（本体只支持 channel）：

**排序 4 个**：最近更新 `mr`、最多愛心 `tf`、最多圖片 `mp`、總排名 `mv`

**分类 27 个**：同人／漢化／日語／CG圖集／禁漫上色、單本／漢化／日語／青年漫／禁漫上色、短篇系列、其他類／3D／角色扮演、韓漫／漢化、English Manga 系列

频道 key 形如 `mr|`（排序）或 `mr|doujin`（分类）。

## 站点结构

| 环节 | 做法 |
| --- | --- |
| 域名 | `tos-*.bytepluses.com/newsvr-2025.txt`，AES 解密得 `Server` 列表 |
| 签名 | `token = md5(ts + "18comicAPPContent")`，`tokenparam = "ts,2.0.16"` |
| 响应 | base64 → `aes-256-ecb` 解密 |
| 列表 | `/categories/filter?o=&c=&page=` |
| 详情 | `/album?id=`，**`series` 数组本身就是章节**（`{id,name,sort}`） |
| 章节 | `/chapter?id=` → `images` 文件名数组 |
| 图片 | `<cdn>/media/photos/<chapterId>/<filename>` |

## 验证

离线 17 项（`tests/jmcomic_test.mjs`）：md5 向量、AES-256 往返、坏密文拒绝、31 频道与 key 唯一性、`latest` 拼装、series 解析排序、单章降级、图片 URL、镜像记忆、付费提示、调用预算、预算重置、章节上限、地址校验。

联网实测：31 频道、80 条/页、详情 4 章、阅读 92/82/73 张图。

## 复测

```sh
node --test tests/jmcomic_test.mjs
python tools/build_repository.py
```
