#!/bin/bash
# common.sh —— natmap 脚本族共享的日志工具
#
# 本文件被三种方式使用，效果一致：
#   * update.sh 由 natmap -e 直接执行，forward/link/notify.sh 与自定义脚本
#     被 update.sh source（同一 shell，重复 source 本文件无害）；
#   * plugin-*/ 下的脚本被 `bash <脚本>` 独立进程调用，各自 source 本文件；
#   * wait-network.sh 由 procd 作为实例 command 执行，自己 source 本文件。
#
# 为什么日志要「文件 + 流」双写：文件给 LuCI「执行日志」页面读，
# 流（stdout / stderr）由 procd 收进系统日志，两端各看各的。
# 写到哪个流由调用方按脚本角色选，不能一概而论：
#
#   natmap_log       文件 + stdout —— 顶层汇报型脚本
#                    （update.sh / forward.sh / link.sh / notify.sh /
#                     wait-network.sh / 各插件的主流程输出）
#
#   natmap_log_err   文件 + stderr  —— stdout 被本脚本挪作他用或可能被
#                    command substitution 捕获的插件（firewall-forward.sh：
#                    部分函数会捕获 stdout，日志走 stderr 才不会被误捕）
#
#   natmap_log_file  仅文件      —— 函数的 stdout/stderr 都承载返回值的
#                    场景（cloudflare_ddns.sh：函数用 stdout 返回记录 id）
#
# 行格式统一为「时间戳 : 实例名 - 消息」，实例名缺省回落 natmap。

NATMAP_LOG_FILE=/var/log/natmap/natmap.log

_natmap_log_line() {
	printf '%s : %s - %s\n' \
		"$(TZ='CST-8' date +'%Y-%m-%d %H:%M:%S')" \
		"${GENERAL_NAT_NAME:-natmap}" "$*"
}

# _natmap_log_to <stdout|stderr|none> <消息...>
_natmap_log_to() {
	local stream="$1"
	shift
	local line
	line="$(_natmap_log_line "$*")"
	[ -d /var/log/natmap ] || mkdir -p /var/log/natmap 2>/dev/null
	printf '%s\n' "$line" >>"$NATMAP_LOG_FILE" 2>/dev/null
	case "$stream" in
	stdout) printf '%s\n' "$line" ;;
	stderr) printf '%s\n' "$line" >&2 ;;
	esac
}

natmap_log() { _natmap_log_to stdout "$@"; }
natmap_log_err() { _natmap_log_to stderr "$@"; }
natmap_log_file() { _natmap_log_to none "$@"; }
