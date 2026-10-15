# 订单记录

每笔确认在提交前先落盘，进程中断或后端重启之后，终端仍能回答这一笔出去没有、结果是什么。

## 为什么需要它

确认请求可能在半路超时：浏览器没收到响应，不代表交易所没收到订单。如果终端不记得这笔提交过，同一次确认再来就会再下一单。

前端那一半早就按这个前提写好了。`web/src/components/OrderTicket.vue` 在确认前把预览 id 写进 `localStorage` 的 `poly:pending-order`，遇到超时或结果不明就改去查结果，而不是再发一单。`web/src/App.vue` 在页面加载时用这个 id 再查一次。`AccountView.vue` 依据 `trading.unresolved` 锁住新订单，等人核对后调 `acknowledge` 解除。

后端原来对不上：没有 `/api/trading/result` 这个路由，`acknowledge` 直接返回成功，预览又只存在进程内存里，重启之后预览、结果、锁定一起消失。

## 一条记录的三个状态

一个预览 id 对应一条记录，记在 `backend/app/journal.py` 的 `Journal` 里：

- `pending`：已经开始提交，还没有结果。
- `finished`：交易所给了明确的接受或拒绝，结果存在 `result` 里。
- `unknown`：提交过程中断了，不知道交易所收到没有。

## 确认时的顺序

`trading.confirm` 按这个顺序走：

1. `get` 先看这笔 id 有没有记录。有定论的把当时的结果原样返回，没定论的抛 `OrderUnknown`。两种情况都不再提交一次。
2. `reserve` 把记录写成 `pending` 并落盘。落盘失败时记录不会留下，异常直接抛出，订单不会送出。
3. 向交易所提交。拿到明确结果后 `finish` 写成 `finished`；提交过程抛异常则 `unknown` 写成 `unknown`。

写文件先写临时文件、刷到磁盘、再改名替换，避免写到一半进程退出留下半截文件。

## 重启之后

`Journal` 在第一次用到时读 `.local/order-journal.json`。读不到文件是正常的，当成没有记录。文件存在但内容损坏，或者某条记录的状态、编号、时间对不上，就抛 `JournalUnavailable`，交易全部暂停。不能把损坏的文件当成空记录，否则锁定会在最不该消失的时候消失。

读到 `pending` 的记录会改成 `unknown`。进程能重新启动，说明上次没走完，这笔结果已经不可知。

`/api/trading/status` 的 `unresolved` 列出所有不是 `finished` 的记录，前端据此显示警告并锁住新订单。记录读不出来时，状态里带上 `error`，前端同样停用下单。

## 两个查询

`GET /api/trading/result?id=...` 返回这条记录的结果。没有记录、或者还没有定论，都返回空。前端把空结果当成「还没有确定结果」来显示。

`acknowledge` 把指定 id 收成 `finished`，结果记为人工核对过、原确认请求永久关闭，然后返回更新后的交易状态。它只解除锁定，不撤单也不重新下单。没有这笔待核对的记录就返回 `order_unknown`。

## 文件

`.local/order-journal.json` 不进 git，这个目录已经在 `.gitignore` 里。里面没有私钥，但有订单 id 和金额。

不要删除这个文件来消除待核对的警告。删掉之后每笔都变成没有记录，已经送到交易所的订单会被再提交一次。要解除锁定走 `acknowledge`。

## 验证

测试在 `backend/tests/test_journal.py`，用临时目录代替 `.local`，签名客户端换成计数器，不碰网络，也不签名。覆盖这些情况：

- 落盘失败时 `confirm` 一次都不提交，记录里也不留下这笔。
- 同一笔 id 确认两次，只提交一次，第二次拿到的是第一次的结果。
- 提交过程抛异常后，记录变成 `unknown`，再确认被拒绝，不会再提交一次。
- 重新读取时 `pending` 变成 `unknown`，`unresolved` 里还有它，已经完成的记录结果不变。
- 文件内容损坏，或者某条记录的状态不在三个之内，加载直接失败。
- `acknowledge` 之后这笔从 `unresolved` 里消失，再确认不会重新提交，重启之后仍然是关闭的。

## 不在这里的

记录是单个文件、单个交易者的。多用户之后一条记录要能回答属于哪个用户的哪个账户，存储方式会换，见 `docs/todo.md`。
