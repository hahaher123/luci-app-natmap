#!/bin/bash
# NATMap
. /usr/share/natmap/common.sh
outter_ip=$1
outter_port=$2
ip4p=$3
inner_port=$4
protocol=$(echo $5 | tr 'a-z' 'A-Z')

# 构建消息内容
msg="${GENERAL_NAT_NAME}
New ${protocol} port mapping: ${inner_port} -> ${outter_ip}:${outter_port}
IP4P: ${ip4p}"
if [ ! -z "$MSG_OVERRIDE" ]; then
	msg="$MSG_OVERRIDE"
fi

# 设置重试次数和时间间隔：固定 10 次 / 5 秒，不再提供「高级设置」开关。
#
# 打洞成功的映射变化只触发一次，通知失败不会被重发，因此必须留出足够的重试窗口：
# PPPoE 重拨 / 路由器重启后 DNS 与上游代理可能尚未就绪，单次尝试失败就等于直接丢通知
# （这正是当初「3 次打洞只收到 2 条」的成因）。最长约 45 秒；发送成功即停，
# 不会拖慢正常路径。
max_retries=10
sleep_time=5

# notify_mode 判断
notify_script=""
case $NOTIFY_MODE in
"telegram_bot")
	notify_script="/usr/share/natmap/plugin-notify/telegram_bot.sh"
	;;
"pushplus")
	notify_script="/usr/share/natmap/plugin-notify/pushplus.sh"
	;;
"serverchan")
	notify_script="/usr/share/natmap/plugin-notify/serverchan.sh"
	;;
"gotify")
	notify_script="/usr/share/natmap/plugin-notify/gotify.sh"
	;;
*)
	notify_script=""
	;;
esac

# ===========================================================================
# 去重：PPPoE 重拨期间 natmap 会对同一映射回调多次（hev-exec.c 里 fork 并发、
# 父进程不等待），每次回调都发一条 Telegram 就会刷屏。相同实例 + 相同映射值
# 在窗口内只发第一条；真实变化（如端口从 63002 变 63000）仍各发一条。
#
# 窗口默认 120 秒：取自 2026-12-07 实机拨号事故 —— wireguard / qB 的重复回调
# 相隔 14~15 秒，webdav 相隔 78 秒（60 秒窗口兜不住后者）。拨号震荡最长不过
# 两三分钟，120 秒足以覆盖；过长会让「真实短时间内再变回原值」被吞，但那种
# 场景本身就是震荡，跳过反而符合意图。
#
# 为什么要 flock：多个 update.sh 并发进到这里，「读记录→比对→写记录」必须是
# 原子的，否则两个同键事件同时读到空记录、双双放行。锁是**每实例**一把，
# 不同实例不互相阻塞；发送本身放在锁外，慢通知（最长 45 秒重试）不会挡住
# 同实例后续的真实变化。
# ===========================================================================
_dedup_window="${NOTIFY_DEDUP_WINDOW:-120}"
case "$_dedup_window" in
'' | *[!0-9]*) _dedup_window=120 ;;
esac

if [ "$_dedup_window" -gt 0 ] 2>/dev/null && [ -n "${notify_script}" ]; then
	_safe_name=$(echo "${GENERAL_NAT_NAME:-natmap}" | sed 's/[^a-zA-Z0-9]/_/g' | awk '{print tolower($0)}')
	# 目录可被 NOTIFY_DEDUP_DIR 覆盖（桩测试用；真机默认 /tmp）
	_dedup_dir="${NOTIFY_DEDUP_DIR:-/tmp/natmap-notify-dedup}"
	_dedup_file="${_dedup_dir}/${_safe_name}.state"
	_dedup_lock="${_dedup_dir}/${_safe_name}.lock"
	mkdir -p "$_dedup_dir" 2>/dev/null

	# 去重键 = 构建好的消息全文（含实例名与全部映射参数），相同即视为重复事件
	_dedup_key=$(printf '%s' "$msg" | md5sum | awk '{print $1}')
	_now=$(date +%s)
	_dedup_skip=0
	_dedup_recorded=0
	exec 9>"$_dedup_lock"
	flock -x 9 2>/dev/null
	if [ -r "$_dedup_file" ]; then
		read -r _last_key _last_ts <"$_dedup_file" 2>/dev/null || _last_key=''
		if [ "$_last_key" = "$_dedup_key" ]; then
			case "$_last_ts" in
			'' | *[!0-9]*) _last_ts=0 ;;
			esac
			if [ $((_now - _last_ts)) -lt "$_dedup_window" ]; then
				_dedup_skip=1
			fi
		fi
	fi
	if [ "$_dedup_skip" -eq 0 ]; then
		printf '%s %s\n' "$_dedup_key" "$_now" >"$_dedup_file"
		_dedup_recorded=1
	fi
	exec 9>&-
fi

if [ "$_dedup_skip" = 1 ]; then
	natmap_log "与上次通知内容相同且未超过 ${_dedup_window} 秒, 已跳过本次重复通知"
	exit 0
fi

if [ -n "${notify_script}" ]; then
	natmap_log "execute notify script (最多尝试 ${max_retries} 次, 间隔 ${sleep_time} 秒)"
	bash "$notify_script" "$msg" "$max_retries" "$sleep_time"
	_send_rc=$?
	# 本次写了去重记录却没发成功 —— 删掉记录，让后续同键事件有机会重发。
	# 否则「第一条失败 + 窗口内后续全跳过」会退化成丢通知（违背本项目一贯的不丢原则）。
	if [ "$_dedup_recorded" = 1 ] && [ "$_send_rc" -ne 0 ]; then
		exec 9>"$_dedup_lock"
		flock -x 9 2>/dev/null
		rm -f "$_dedup_file"
		exec 9>&-
		# 显式透传插件的失败码：否则脚本末尾的 exec 9>&- 会把 $? 冲成 0，
		# 上游（update.sh / 调用者）会误以为通知成功。
		exit "$_send_rc"
	fi
fi
