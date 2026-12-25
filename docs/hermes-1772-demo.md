# 1772 · Coffeebar 双模式离线验证

本页保留早期离线草稿记录。当前使用 [0684、0685 和四个 TA 分群](ta-audiences.md)。

2026-12-25 在「coffeebar演示」项目创建并回读两张草稿。两张画布各 7 个节点、6 条连线，均为单次入口、优先匹配特征分流、5 个独立结束节点。无任何发送节点，未发布。

- [0678 AI 决策 Demo｜智能流量分配（离线验证）](https://web-ta-demo.thinkingdata.cn/#/hermes/flow/edit?flowUuid=0678_4977102102&currentProjectId=1772)
- [0679 AI 决策 Demo｜个性化路径选择（离线验证）](https://web-ta-demo.thinkingdata.cn/#/hermes/flow/edit?flowUuid=0679_8075116119&currentProjectId=1772)

## 分流核对

入口同时要求 is_demo_user 为真和字符串账号命中固定的 10 人名单。项目中没有专用决策路由属性，采用离线快照，将预计算选中的账号写进对应分支的匹配条件。没有修改用户属性或通道。

本地在独立内存库初始化两种模式的模拟历史，分别使用各自的 M012 快照。样本按用户内部编号升序编为 1 至 10。样本 1 至 9 的种子为 41 加样本号，奇数用模拟分群 A，偶数用 B。前 6 人开放三个渠道，第 7 人仅开放 Email，第 8 人仅开放 Webhook，第 9 人关闭全部渠道。不触达始终可选。第 10 人故意没有预测，用于核对默认出口。

| 样本 | 智能流量分配 | 个性化路径选择 |
|---:|---|---|
| 1 | In-App | Email |
| 2 | In-App | In-App |
| 3 | In-App | Email |
| 4 | In-App | In-App |
| 5 | In-App | Email |
| 6 | In-App | In-App |
| 7 | Email | Email |
| 8 | Webhook | Webhook |
| 9 | 不触达 | 不触达 |
| 10 | 未命中 | 未命中 |

Hermes 预览确认了四个显式出口的人数。按 Webhook、Email、In-App、不触达顺序，0678 为 1、1、6、1，0679 为 1、4、3、1。保存后重新读取入口、分支和连线，用项目查询按优先级重放，20 个结果与以上预期一致。每张画布的第 10 人走默认出口。分群和资格为模拟输入，这些数量不代表转化效果。

## 运行边界

0678 调用 Hermes 测试运行返回 SAVE_AND_SUBMIT_NO_ACTION_NODE，平台要求至少一个推送动作节点。0679 采用同样的无发送结构，未再提交测试。两张草稿回读均为 mapping_status=0、has_data=false。上述数据来自预估和只读重放，没有产生引擎运行记录，也没有触发飞书、邮件或客户端弹窗。路由为静态快照，后续实时接入见[联调说明](integration.md)。
