"use strict";
"require form";
"require fs";
"require rpc";
"require ui";
"require view";
"require tools.widgets as widgets";

var callServiceList = rpc.declare({
  object: "service",
  method: "list",
  params: ["name"],
  expect: { "": {} },
});

function getInstances() {
  return L.resolveDefault(callServiceList("natmap"), {}).then(function (res) {
    try {
      return res.natmap.instances || {};
    } catch (e) {}
    return {};
  });
}

// 返回 { status, instances }：
//   status    section_id -> 该实例最近一次打洞结果（/var/run/natmap/<pid>.json）
//   instances section_id -> procd 侧的实例状态（running / pid）
//
// instances 单独返回，是为了能在页面上显示「运行状态」。一个实例如果因为配置校验
// 失败而根本没被 procd 声明（例如「自定义脚本路径」指向一个已不存在的文件），
// 它既没有打洞结果、也不会在日志里留下任何自己的行 —— 页面上就是一片空白，
// 用户无从判断是「没打洞成功」还是「服务压根没起来」。这两件事必须能分开看。
function getStatus() {
  return getInstances().then(function (instances) {
    var promises = [];
    var status = {};
    for (var key in instances) {
      var i = instances[key];
      if (i.running && i.pid) {
        var f = "/var/run/natmap/" + i.pid + ".json";
        (function (k) {
          promises.push(
            fs
              .read(f)
              .then(function (res) {
                status[k] = JSON.parse(res);
              })
              .catch(function (e) {})
          );
        })(key);
      }
    }
    return Promise.all(promises).then(function () {
      return { status: status, instances: instances };
    });
  });
}

// 执行日志：日志落在 /var/log/natmap/natmap.log（/var 是 /tmp 的符号链接，
// 即 tmpfs，重启后清空、不写 flash）。这里只读日志尾部，避免长日志把页面拖慢。
var LOG_PATH = "/var/log/natmap/natmap.log";
var LOG_TAIL_LINES = 500;
var LOG_POLL_MS = 5000;

function renderLogPanel() {
  var pre, btnRefresh, btnClear, chkAuto, topBox;
  var timer = null;

  function stopPolling() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function load() {
    return fs
      .read(LOG_PATH)
      .then(function (res) {
        var lines = String(res || "").split(/\r?\n/);
        while (lines.length && lines[lines.length - 1] === "") lines.pop();
        var tail = lines.slice(-LOG_TAIL_LINES);
        pre.textContent = tail.length ? tail.join("\n") : _("No log yet.");
        pre.scrollTop = pre.scrollHeight;
      })
      .catch(function () {
        pre.textContent = _("No log yet.");
      });
  }

  pre = E(
    "pre",
    {
      style:
        "margin:.5em 0 0;padding:.6em;max-height:20em;overflow:auto;" +
        "white-space:pre-wrap;word-break:break-all;font-size:90%;line-height:1.4",
    },
    [_("Loading...")]
  );

  btnRefresh = E("button", { class: "btn cbi-button cbi-button-action" }, [
    _("Refresh"),
  ]);

  chkAuto = E("input", {
    type: "checkbox",
    style: "margin:0 .35em 0 0;vertical-align:middle",
  });

  btnClear = E(
    "button",
    { class: "btn cbi-button cbi-button-reset", style: "margin-left:1em" },
    [_("Clear")]
  );

  btnRefresh.addEventListener("click", function () {
    load();
  });

  // 自动刷新：页面被 LuCI 卸载（节点脱离文档）后自动停表，避免后台空转
  chkAuto.addEventListener("change", function () {
    stopPolling();
    if (chkAuto.checked)
      timer = setInterval(function () {
        if (!pre.isConnected) {
          stopPolling();
          chkAuto.checked = false;
          return;
        }
        load();
      }, LOG_POLL_MS);
  });

  btnClear.addEventListener("click", function () {
    fs
      .write(LOG_PATH, "")
      .then(function () {
        ui.addNotification(null, E("p", {}, [_("Log cleared.")]));
        return load();
      })
      .catch(function () {
        ui.addNotification(
          null,
          E("p", {}, [_("Failed to clear log.")]),
          "danger"
        );
      });
  });

  // 工具行与日志正文放在一个"可吸附"容器里：鼠标滚到页面下方时，
  // 容器顶部会贴在视口顶部（sticky），日志始终可见，不用来回滚动。
  topBox = E(
    "div",
    {
      style:
        "position:sticky;top:0;z-index:5;padding:.4em 0 .6em;" +
        "background:var(--background-color,#fff)",
    },
    [
      E("div", { style: "margin:.6em 0" }, [
        btnRefresh,
        E("label", { style: "margin-left:1em;white-space:nowrap" }, [
          chkAuto,
          _("Auto refresh (5s)"),
        ]),
        btnClear,
      ]),
      pre,
    ]
  );

  return {
    node: E("div", { class: "cbi-section" }, [
      E("h3", {}, [_("Execution Log")]),
      E("div", { class: "cbi-section-descr" }, [
        E("code", {}, [LOG_PATH]),
        " ",
        _("Stored in tmpfs, cleared on reboot. Timestamps are UTC+8."),
      ]),
      topBox,
    ]),
    refresh: load,
  };
}

return view.extend({
  load: function () {
    return getStatus();
  },
  render: function (data) {
    var m, s, o;
    var status = (data && data.status) || {};
    var instances = (data && data.instances) || {};

    m = new form.Map("natmap", _("NatMap Settings"));
    s = m.section(form.GridSection, "natmap");
    s.addremove = true;
    s.anonymous = true;
    s.sortable = true;

    s.tab("general", _("General Settings"));
    s.tab("forward", _("Forward Settings"));
    s.tab("notify", _("Notify Settings"));
    s.tab("link", _("Link Settings"));
    s.tab("custom", _("Custom Settings"));

    // o = s.option(form.DummyValue, '_nat_name', _('Name'));
    // o.modalonly = false;
    // o.textvalue = function (section_id) {
    // 	var s = status[section_id];
    // 	if (s) return s.name;
    // };

    // **********************************************************************
    // general
    // **********************************************************************
    o = s.taboption("general", form.Value, "general_nat_name", _("Name"));
    o.datatype = "string";
    // o.modalonly = true;
    o.rmempty = false;

    o = s.taboption(
      "general",
      form.ListValue,
      "general_nat_protocol",
      _("Protocol")
    );
    o.default = "tcp";
    o.value("tcp", _("TCP"));
    o.value("udp", _("UDP"));

    o = s.taboption(
      "general",
      form.ListValue,
      "general_ip_address_family",
      _("Restrict to address family")
    );
    o.modalonly = true;
    o.value("", _("IPv4 and IPv6"));
    o.value("ipv4", _("IPv4 only"));
    o.value("ipv6", _("IPv6 only"));

    o = s.taboption(
      "general",
      widgets.NetworkSelect,
      "general_wan_interface",
      _("Wan Interface")
    );
    o.modalonly = true;
    o.rmempty = false;

    o = s.taboption(
      "general",
      form.Flag,
      "general_wait_network",
      _("Wait for network ready"),
      _(
        "Do not start hole punching until the wan interface is up and the stun server is reachable"
      )
    );
    o.default = true;
    o.modalonly = true;

    o = s.taboption(
      "general",
      form.Value,
      "general_wait_network_timeout",
      _("Network ready wait timeout"),
      _("Seconds; start natmap anyway after timeout")
    );
    o.datatype = "uinteger";
    o.default = 120;
    o.modalonly = true;
    o.depends("general_wait_network", "1");

    o = s.taboption(
      "general",
      form.Value,
      "general_interval",
      _("Keep-alive interval")
    );
    o.datatype = "uinteger";
    o.modalonly = true;
    o.rmempty = false;

    o = s.taboption(
      "general",
      form.Value,
      "general_stun_server",
      _("STUN server")
    );
    o.datatype = "host";
    o.modalonly = true;
    o.optional = false;
    o.rmempty = false;
    // 新建规则时的默认值与 /etc/config/natmap 的出厂值保持一致，
    // 否则新建实例会留空，必须手动填才能启动。
    o.default = "stun.fitauto.ru";

    o = s.taboption(
      "general",
      form.Value,
      "general_http_server",
      _("HTTP server"),
      _("For TCP mode")
    );
    o.datatype = "host";
    o.modalonly = true;
    o.rmempty = false;

    o = s.taboption("general", form.Value, "general_bind_port", _("Bind port"));
    o.datatype = "port";
    o.rmempty = false;

    // **********************************************************************
    // forward
    // **********************************************************************
    o = s.taboption(
      "forward",
      form.Flag,
      "forward_enable",
      _("Enable Forward")
    );
    o.default = false;
    o.modalonly = true;
    // o.ucioption = 'forward_mode';
    // o.load = function (section_id) {
    // 	return this.super('load', section_id) ? '1' : '0';
    // };
    // o.write = function (section_id, formvalue) { };

    o = s.taboption(
      "forward",
      form.ListValue,
      "forward_mode",
      _("Forward mode")
    );
    o.default = "firewall";
    o.value("firewall", _("firewall dnat"));
    o.value("natmap", _("natmap"));
    o.value("ikuai", _("ikuai"));
    // o.depends('forward_enable', '1');

    // forward_natmap, forward_ikuai, forward_firewall
    o = s.taboption(
      "forward",
      form.Value,
      "forward_target_ip",
      _("Forward target")
    );
    o.datatype = "ip4addr";
    o.modalonly = true;
    o.depends("forward_mode", "firewall");
    o.depends("forward_mode", "natmap");
    o.depends("forward_mode", "ikuai");

    o = s.taboption(
      "forward",
      form.Value,
      "forward_target_port",
      _("Forward target port"),
      _("0 will forward to the out port get from STUN")
    );
    o.datatype = "port";
    o.modalonly = true;
    o.depends("forward_mode", "firewall");
    o.depends("forward_mode", "natmap");
    o.depends("forward_mode", "ikuai");

    // forward_firewall
    o = s.taboption(
      "forward",
      widgets.NetworkSelect,
      "forward_firewall_target_interface",
      _("Target_Interface"),
      _(
        "Target interface of the port forwarding (IPv4). The IPv6 allow rule falls back to the lan zone when this is empty."
      )
    );
    o.modalonly = true;
    o.depends("forward_mode", "firewall");

    // forward_ikuai
    o = s.taboption(
      "forward",
      form.Value,
      "forward_ikuai_web_url",
      _("Ikuai Web URL"),
      _(
        "such as http://127.0.0.1:8080 or http://ikuai.lan:8080.if use host,must close Rebind protection in DHCP/DNS."
      )
    );
    o.datatype = "string";
    o.modalonly = true;
    o.depends("forward_mode", "ikuai");

    o = s.taboption(
      "forward",
      form.Value,
      "forward_ikuai_username",
      _("Ikuai Username")
    );
    o.datatype = "string";
    o.modalonly = true;
    o.depends("forward_mode", "ikuai");

    o = s.taboption(
      "forward",
      form.Value,
      "forward_ikuai_password",
      _("Ikuai Password")
    );
    o.password = true;
    o.modalonly = true;
    o.depends("forward_mode", "ikuai");

    o = s.taboption(
      "forward",
      form.ListValue,
      "forward_ikuai_mapping_protocol",
      _("Ikuai Mapping Protocol"),
      _("such as tcp or udp or tcp+udp")
    );
    o.modalonly = true;
    o.value("tcp+udp", _("TCP+UDP"));
    o.value("tcp", _("TCP"));
    o.value("udp", _("UDP"));
    o.depends("forward_mode", "ikuai");

    o = s.taboption(
      "forward",
      form.Value,
      "forward_ikuai_mapping_wan_interface",
      _("Ikuai Mapping Wan Interface"),
      _("such as adsl_1 or wan")
    );
    o.datatype = "string";
    o.modalonly = true;
    o.depends("forward_mode", "ikuai");

    // forward_advanced
    o = s.taboption(
      "forward",
      form.Flag,
      "forward_advanced_enable",
      _("Advanced Settings")
    );
    o.default = false;
    o.modalonly = true;
    o.depends("forward_mode", "ikuai");

    o = s.taboption(
      "forward",
      form.Value,
      "forward_advanced_max_retries",
      _("Max Retries"),
      _("The maximum number of retries, the default is 10. 0 means unlimited retries, use with caution.")
    );
    o.datatype = "uinteger";
    o.default = 10;
    o.modalonly = true;
    o.rmempty = false;
    o.depends("forward_advanced_enable", "1");

    o = s.taboption(
      "forward",
      form.Value,
      "forward_advanced_sleep_time",
      _("Retry Interval"),
      _("The retry interval is in seconds. The default value is 3 seconds. 0 means the interval is 0 seconds.")
    );
    o.datatype = "uinteger";
    o.default = 3;
    o.modalonly = true;
    o.rmempty = false;
    o.depends("forward_advanced_enable", "1");

    // **********************************************************************
    // notify
    // **********************************************************************
    o = s.taboption("notify", form.Flag, "notify_enable", _("Enable Notify"));
    o.default = false;
    o.modalonly = true;

    o = s.taboption(
      "notify",
      form.ListValue,
      "notify_mode",
      _("Notify channel")
    );
    o.default = "telegram_bot";
    o.modalonly = true;
    o.value("telegram_bot", _("Telegram Bot"));
    o.value("pushplus", _("PushPlus"));
    o.value("serverchan", _("ServerChan"));
    o.value("gotify", _("Gotify"));

    // 重复通知抑制窗口：拨号重连时 natmap 会对同一映射多次回调，
    // 相同内容在窗口内只发一次。0 表示不去重（每次回调都发）。
    o = s.taboption(
      "notify",
      form.Value,
      "notify_dedup_window",
      _("Duplicate notice window (seconds, 0=off)")
    );
    o.default = 120;
    o.datatype = "uinteger";
    o.modalonly = true;
    o.depends("notify_enable", "1");

    // notify_telegram_bot
    o = s.taboption(
      "notify",
      form.Value,
      "notify_telegram_bot_chat_id",
      _("Chat ID")
    );
    o.description =
      _("Get chat_id") +
      ' <a href="https://t.me/getuserIDbot" target="_blank">' +
      _("Click here") +
      "</a>" +
      _(
        ".<br />If you want to send to a group/channel, please create a non-Chinese group/channel (for easier chatid lookup, you can rename it later).<br />Add the bot to the group, send a message, and use https://api.telegram.org/bot token /getUpdates to obtain the chatid."
      );
    o.datatype = "string";
    o.modalonly = true;
    o.depends("notify_mode", "telegram_bot");

    o = s.taboption(
      "notify",
      form.Value,
      "notify_telegram_bot_token",
      _("Telegram Token")
    );
    o.description =
      _("Get Bot") +
      ' <a href="https://t.me/BotFather" target="_blank">' +
      _("Click here") +
      "</a>" +
      _(".<br />Send a message to the created bot to initiate a conversation.");
    o.password = true;
    o.modalonly = true;
    o.depends("notify_mode", "telegram_bot");

    o = s.taboption(
      "notify",
      form.Value,
      "notify_telegram_bot_proxy",
      _("http proxy")
    );
    o.datatype = "string";
    o.modalonly = true;
    o.depends("notify_mode", "telegram_bot");

    //notify_pushplus
    o = s.taboption(
      "notify",
      form.Value,
      "notify_pushplus_token",
      _("PushPlus Token")
    );
    o.description =
      _("Get Instructions") +
      ' <a href="http://www.pushplus.plus/" target="_blank">' +
      _("Click here") +
      "</a>";
    o.password = true;
    o.modalonly = true;
    o.depends("notify_mode", "pushplus");

    // serverchan
    o = s.taboption(
      "notify",
      form.Value,
      "notify_serverchan_sendkey",
      _("ServerChan sendkey")
    );
    o.description =
      _("Get Instructions") +
      ' <a href="https://sct.ftqq.com/" target="_blank">' +
      _("Click here") +
      "</a>" +
      _(
        ".<br />Since the asynchronous push queue is used, only whether the put into the queue is successful is detected."
      );
    o.password = true;
    o.modalonly = true;
    o.depends("notify_mode", "serverchan");

    // notify_serverchan_advanced
    o = s.taboption(
      "notify",
      form.Flag,
      "notify_serverchan_advanced_enable",
      _("ServerChan Advanced Settings")
    );
    o.default = false;
    o.modalonly = true;
    o.depends("notify_mode", "serverchan");

    o = s.taboption(
      "notify",
      form.Value,
      "notify_serverchan_advanced_url",
      _("Self-built Server Url")
    );
    o.description = _(
      "such as http://127.0.0.1:8080 or http://ikuai.lan:8080 ."
    );
    o.datatype = "string";
    o.modalonly = true;
    o.depends("notify_serverchan_advanced_enable", "1");

    // gotify
    o = s.taboption("notify", form.Value, "notify_gotify_url", _("Gotify url"));
    o.description =
      _("Get Instructions") +
      ' <a href="https://gotify.net/" target="_blank">' +
      _("Click here") +
      "</a>";
    o.datatype = "string";
    o.modalonly = true;
    o.depends("notify_mode", "gotify");

    o = s.taboption(
      "notify",
      form.Value,
      "notify_gotify_token",
      _("Gotify Token")
    );
    o.password = true;
    o.modalonly = true;
    o.depends("notify_mode", "gotify");

    o = s.taboption(
      "notify",
      form.Value,
      "notify_gotify_priority",
      _("Gotify priority")
    );
    o.datatype = "uinteger";
    o.default = 5;
    o.modalonly = true;
    o.depends("notify_mode", "gotify");

    // **********************************************************************
    // link
    // **********************************************************************
    o = s.taboption("link", form.Flag, "link_enable", _("Enable link setting"));
    o.modalonly = true;
    o.default = false;

    o = s.taboption("link", form.ListValue, "link_mode", _("Service"));
    o.default = "qbittorrent";
    o.modalonly = true;
    o.value("emby", _("Emby"));
    o.value("qbittorrent", _("qBittorrent"));
    o.value("transmission", _("Transmission"));
    o.value("cloudflare_origin_rule", _("Cloudflare Origin Rule"));
    o.value("cloudflare_redirect_rule", _("Cloudflare Redirect Rule"));
    o.value("cloudflare_ddns", _("Cloudflare DDNS"));

    //
    // link_cloudflare
    o = s.taboption(
      "link",
      form.Value,
      "link_cloudflare_token",
      _("Cloudflare Token")
    );
    o.password = true;
    o.modalonly = true;
    o.depends("link_mode", "cloudflare_origin_rule");
    o.depends("link_mode", "cloudflare_redirect_rule");
    o.depends("link_mode", "cloudflare_ddns");

    o = s.taboption(
      "link",
      form.Value,
      "link_cloudflare_zone_id",
      _("Cloudflare Zone ID")
    );
    o.datatype = "string";
    o.modalonly = true;
    o.depends("link_mode", "cloudflare_origin_rule");
    o.depends("link_mode", "cloudflare_redirect_rule");
    o.depends("link_mode", "cloudflare_ddns");

    //link_cloudflare_ddns
    o = s.taboption(
      "link",
      form.ListValue,
      "link_cloudflare_ddns_type",
      _("Cloudflare DNS Type")
    );
    o.description = _(
      "cloudflare dns type, eg: AAAA、HTTPS、SRV, default: AAAA(IP4P)."
    );
    o.modalonly = true;
    o.default = "AAAA";
    o.value("AAAA", _("AAAA (IP4P)"));
    o.value("HTTPS", _("HTTPS"));
    o.value("SRV", _("SRV"));
    o.depends("link_mode", "cloudflare_ddns");

    o = s.taboption(
      "link",
      form.Value,
      "link_cloudflare_ddns_domain",
      _("Cloudflare DDNS Domain")
    );
    o.description =
      _("cloudflare ddns domain, eg: www.example.com.") +
      _("<br />before use it, must add dns record in cloudflare DNS.");
    o.datatype = "host";
    o.modalonly = true;
    o.depends("link_mode", "cloudflare_ddns");

    o = s.taboption(
      "link",
      form.Value,
      "link_cloudflare_ddns_ttl",
      _("dns record ttl")
    );
    o.description = _("ttl of dns record, use seconds as unit, default 60.");
    o.datatype = "uinteger";
    o.default = 60;
    o.modalonly = true;
    o.depends("link_mode", "cloudflare_ddns");

    // link_cloudflare_ddns_https_type
    o = s.taboption(
      "link",
      form.Value,
      "link_cloudflare_ddns_https_priority",
      _("HTTPS record Priority")
    );
    o.description = _("Priority of HTTPS record, default 1.");
    o.datatype = "uinteger";
    o.default = 1;
    o.modalonly = true;
    o.depends("link_cloudflare_ddns_type", "HTTPS");

    // link_cloudflare_ddns_srv_type
    o = s.taboption(
      "link",
      form.Value,
      "link_cloudflare_ddns_srv_target_domain",
      _("SRV record Target Domain")
    );
    o.description = _("Target domain of SRV record. eg: www.example.com.");
    o.datatype = "host";
    o.modalonly = true;
    o.depends("link_cloudflare_ddns_type", "SRV");

    o = s.taboption(
      "link",
      form.Value,
      "link_cloudflare_ddns_srv_priority",
      _("SRV record Priority")
    );
    o.description = _("Priority of SRV record, default 1.");
    o.datatype = "uinteger";
    o.default = 1;
    o.modalonly = true;
    o.depends("link_cloudflare_ddns_type", "SRV");

    o = s.taboption(
      "link",
      form.Value,
      "link_cloudflare_ddns_srv_weight",
      _("SRV record Weight")
    );
    o.description = _("Weight of SRV record, default 1.");
    o.datatype = "uinteger";
    o.default = 1;
    o.modalonly = true;
    o.depends("link_cloudflare_ddns_type", "SRV");

    // link_cloudflare_origin_rule
    o = s.taboption(
      "link",
      form.Value,
      "link_cloudflare_origin_rule_name",
      _("Origin Rule Name")
    );
    o.datatype = "string";
    o.modalonly = true;
    o.depends("link_mode", "cloudflare_origin_rule");

    // link_cloudflare_redirect_rule
    o = s.taboption(
      "link",
      form.Value,
      "link_cloudflare_redirect_rule_name",
      _("Redirect Rule Name")
    );
    o.datatype = "string";
    o.modalonly = true;
    o.depends("link_mode", "cloudflare_redirect_rule");
    o = s.taboption(
      "link",
      form.Value,
      "link_cloudflare_redirect_rule_target_url",
      _("Redirect Rule Target URL")
    );
    o.description =
      _(
        "Used with DDNS to redirect visitors to the specified URL, e.g. http://1.2.3.4:1234 or http://abc.com:1234/abc ."
      ) +
      _(
        "<br />To use the current NAT-mapped external port, replace the port in the URL with NEW_PORT, e.g. http://1.2.3.4:NEW_PORT/ ."
      );
    o.datatype = "string";
    o.modalonly = true;
    o.depends("link_mode", "cloudflare_redirect_rule");

    // link_emby
    o = s.taboption(
      "link",
      form.Value,
      "link_emby_url",
      _("EMBY URL"),
      _(
        "such as http://127.0.0.1:8080 or http://ikuai.lan:8080.if use host,must close Rebind protection in DHCP/DNS."
      )
    );
    o.datatype = "string";
    o.modalonly = true;
    o.depends("link_mode", "emby");

    o = s.taboption("link", form.Value, "link_emby_api_key", _("API Key"));
    o.password = true;
    o.modalonly = true;
    o.depends("link_mode", "emby");

    o = s.taboption(
      "link",
      form.Flag,
      "link_emby_use_https",
      _("Update HTTPS Port"),
      _("Set to False if you want to use HTTP")
    );
    o.default = false;
    o.modalonly = true;
    o.depends("link_mode", "emby");

    o = s.taboption(
      "link",
      form.Flag,
      "link_emby_update_host_with_ip",
      _("Update host with IP")
    );
    o.default = false;
    o.modalonly = true;
    o.depends("link_mode", "emby");

    // link_qbittorrent
    o = s.taboption(
      "link",
      form.Value,
      "link_qb_web_url",
      _("Web UI URL"),
      _(
        "such as http://127.0.0.1:8080 or http://ikuai.lan:8080.if use host,must close Rebind protection in DHCP/DNS."
      )
    );
    o.datatype = "string";
    o.modalonly = true;
    o.depends("link_mode", "qbittorrent");

    // 认证方式二选一：账号密码（默认）或 API Key（qBittorrent >= 5.2.0）。
    //
    // depends 的语义必须记牢：多次 depends() 之间是「或」，只有传对象才是「且」
    // （luci-base 的 form.js：depends() 每次 push 一组，isDependencySatisfied()
    // 对组间取或、组内取且）。下面三处凭据都要「服务是 qBittorrent 且 认证方式=X」，
    // 所以必须用对象形式；拆成两次字符串 depends() 会让账号密码在所有服务下都冒出来。
    o = s.taboption(
      "link",
      form.ListValue,
      "link_qb_auth_mode",
      _("Authentication")
    );
    o.default = "password";
    o.modalonly = true;
    o.depends("link_mode", "qbittorrent");
    o.value("password", _("Username & Password"));
    o.value("apikey", _("API Key"));

    // 两种方式的凭据都 retain：依赖不满足时 LuCI 默认会把该选项从配置里删掉
    // （form.js 的 parse()：`else if (!this.retain) remove(...)`），
    // 那样来回切一次模式就把另一边的密码 / Key 抹掉了，切回来还得重填。
    o = s.taboption("link", form.Value, "link_qb_username", _("Username"));
    o.datatype = "string";
    o.modalonly = true;
    o.retain = true;
    o.depends({ link_mode: "qbittorrent", link_qb_auth_mode: "password" });

    o = s.taboption("link", form.Value, "link_qb_password", _("Password"));
    o.password = true;
    o.modalonly = true;
    o.retain = true;
    o.depends({ link_mode: "qbittorrent", link_qb_auth_mode: "password" });

    o = s.taboption(
      "link",
      form.Value,
      "link_qb_api_key",
      _("API Key"),
      _(
        "Requires qBittorrent 5.2.0 or newer. Generate it in qBittorrent: Preferences > WebUI > API Key. It looks like qbt_ followed by 28 characters, and rotating it invalidates the previous one immediately."
      )
    );
    o.password = true;
    o.modalonly = true;
    o.retain = true;
    o.depends({ link_mode: "qbittorrent", link_qb_auth_mode: "apikey" });

    o = s.taboption(
      "link",
      form.Flag,
      "link_qb_allow_ipv6",
      _("Allow IPv6"),
      _(
        "Allow incoming IPv6 connections on the hole punched port, regardless of the IPv6 address of the device, so a changing IPv6 suffix does not matter. Both TCP and UDP are opened."
      )
    );
    o.default = false;
    o.modalonly = true;
    o.depends("link_mode", "qbittorrent");

    // link_transmission
    o = s.taboption(
      "link",
      form.Value,
      "link_tr_rpc_url",
      _("RPC URL"),
      _(
        "such as http://127.0.0.1:8080 or http://ikuai.lan:8080.if use host,must close Rebind protection in DHCP/DNS."
      )
    );
    o.datatype = "string";
    o.modalonly = true;
    o.depends("link_mode", "transmission");

    o = s.taboption("link", form.Value, "link_tr_username", _("Username"));
    o.datatype = "string";
    o.modalonly = true;
    o.depends("link_mode", "transmission");

    o = s.taboption("link", form.Value, "link_tr_password", _("Password"));
    o.password = true;
    o.modalonly = true;
    o.depends("link_mode", "transmission");

    o = s.taboption(
      "link",
      form.Flag,
      "link_tr_allow_ipv6",
      _("Allow IPv6"),
      _(
        "Allow incoming IPv6 connections on the hole punched port, regardless of the IPv6 address of the device, so a changing IPv6 suffix does not matter. Both TCP and UDP are opened."
      )
    );
    o.modalonly = true;
    o.default = false;
    o.depends("link_mode", "transmission");

    // **********************************************************************
    // Custom Settings
    // **********************************************************************
    o = s.taboption(
      "custom",
      form.Flag,
      "custom_script_enable",
      _("Enable custom script's config")
    );
    o.modalonly = true;
    o.default = false;

    o = s.taboption(
      "custom",
      form.Value,
      "custom_script_path",
      _("custom script")
    );
    o.description =
      _("custom script path,such as /etc/natmap/custom.sh .argument format:") +
      _("<br />outter_ip=$1") +
      _("<br />outter_port=$2") +
      _("<br />ip4p=$3") +
      _("<br />inner_port=$4") +
      _("<br />protocol=$5");

    // o.depends('custom_script_enable', '1');
    // 用 string 而不是 file：file 会在保存时硬性要求路径存在，于是「路径指向一个
    // 已被删除的文件」会让整个实例连保存都做不了。与运行时的宽容策略（文件不可读
    // 就跳过并写日志）保持一致。
    o.datatype = "string";
    o.modalonly = true;

    // **********************************************************************
    // status
    // **********************************************************************
    // 运行状态：与「External IP/Port」放在一起，先看它再判断打得通没有 ——
    // 只有它显示「运行中」，下面的外部 IP/端口才有意义。
    o = s.option(form.DummyValue, "_run_state", _("Run state"));
    o.modalonly = false;
    o.textvalue = function (section_id) {
      var i = instances[section_id];
      if (!i || !i.running) return _("Not started");
      return _("Running");
    };

    o = s.option(form.DummyValue, "_external_ip", _("External IP"));
    o.modalonly = false;
    o.textvalue = function (section_id) {
      var s = status[section_id];
      if (s) return s.ip;
    };

    o = s.option(form.DummyValue, "_external_port", _("External Port"));
    o.modalonly = false;
    o.textvalue = function (section_id) {
      var s = status[section_id];
      if (s) return s.port;
    };

    // **********************************************************************
    // natmap_enable
    // **********************************************************************
    o = s.option(form.Flag, "natmap_enable", _("enable"));
    o.editable = true;
    o.modalonly = false;

    return m.render().then(function (node) {
      var log = renderLogPanel();

      // 日志面板不放在页面内容之后，而是**页首**：
      // 页面本身很长（含状态、联动、自定义等大段配置），把日志放末尾意味着每次
      // 想看日志都要先滚到底，改配置和看回显无法在同一屏内对照。
      //
      // 注意：这里必须用 insertBefore，所以 then() 的回调**必须接住 node 参数**
      // （漏掉会直接 `ReferenceError: node is not defined`，整个页面白屏报错）。
      node.insertBefore(log.node, node.firstChild);

      // 挂载后再拉日志，首次渲染就能滚到底部
      log.refresh();
      return node;
    });
  },
});
