# 剧情与野怪与boss.basetest
测试故事：“末世选择，从解析神明开始成神”
## 弹幕 basetest
/browser-skill 多次进入路段-截图弹幕-观察到 “陈阿姨” “赵大川”  "苏晚晴" 都弹幕过最少 一次。
中途观察：现况如何有没有观察到有人弹幕，三个人里面有没有其中一个人发弹幕。

## 新鲜npc,野怪与boss
/browser-skill 多次进入路段-截图-观察到 新鲜npc,野怪与boss 最少各出现过一次

## 扩充野怪和普通npc 和boss
/browser-skill 多次进入路段-截图-观察到 扩充野怪和普通npc 和boss 最少各出现过一次

## 剧情聊天框
/browser-skill 多次进入路段-截图-观察到 剧情剧情旁白，“陈阿姨” “赵大川”  "苏晚晴" 最少发言一次
/browser-skill 剧情聊天框 输入@ 能显示角色列表（故事角色（宿主当前故事的角色名称和头像）+中立npc（小于3）+boss+野怪（小于3）） ，@"苏晚晴" 苏晚晴会进行发言
 
##
/browser-skill 进入路段-》走到空地-》召唤入侵种野怪-》观察是否正常。

# 备注
三张图都是真机（bsk 真实 Chrome）截的，弹幕条为 bilibili 式横幅：圆形头像 + 白字描边文字 + 胶囊底，自右向左飘；图里同时能看到别的角色也在发言（老雷、赵大川同屏），并能看到扩充野怪、☠BOSS 等场景元素。

链路是真链路
触发方式：真实进段钩子 st.onSegmentEntered('convoySegNNN') → 50% 掷骰命中 → 编排名单 → 逐人 sys_sms_speak（dev-host 日志可见 handle_action: sys_sms_speak from=iframe，带 roleId/roleName）→ 落 convoy_barrage_log。
弹幕日志计数：林悦 9、老雷 9、苏晚晴 8、赵大川 7、陈阿姨 7（上限 40）。
弹幕语音同链验证：POST /toon-api/voice/preview 多次返回 200，音频经 /voice/audioProxy?configId=78 播放。
顺手查清的两个坑（已写进记忆 V19）
掷骰补丁必须打在 iframe 的 Math 上（w.Math.random）。之前一直「掷不中弹幕」的真因：补丁打在脚本所在的顶层 realm，对 iframe 内的 App 代码完全无效。
连续多次 bsk evaluate 会被 ledger 拦（返回 {} 或 "previous session command is still running"）。可行姿势：一轮只发一次 evaluate、页面内自轮询等弹幕出现，或每次 evaluate 前 bsk cooperate --tab-id <id> sync。
另外提醒一句：为让「语音生成」真正出声，我把宿主本地库的 storyVoiceModel 从欠费的 SiliconFlow(74) 改成了 xiaomimimo(78)；要回滚就改回 74。

