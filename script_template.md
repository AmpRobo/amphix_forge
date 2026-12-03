# Provision 脚本开头写法（script header template）

在 AmphiX Forge 的 **Provision** 页面选中一个 `.sh` 脚本时，App 会读取脚本开头的注释，
生成标题、说明和一组可配置的参数栏（放在 Run 栏下方）。点击 Run 后，每个参数的值以
**同名环境变量** 传给脚本。

本文是写法说明和可直接复制的模板。解析代码在 [`shared/scriptHeader.ts`](shared/scriptHeader.ts)。

---

## 1. 最小示例

```bash
#!/usr/bin/env bash
# @title       Flash controller firmware
# @description Flashes the motor controller over serial.
#
# @option PORT    select:/dev/ttyUSB0|/dev/ttyACM0  "Serial port"  /dev/ttyUSB0
# @option BAUD    number:9600..921600               "Baud rate"    115200 -- Must match the bootloader
# @option VERIFY  bool                              "Verify after flashing"  true
# @option HOST    string                            "Robot host"   "robot 1.local"

set -euo pipefail

echo "Flashing via ${PORT} at ${BAUD} baud (verify=${VERIFY}, host=${HOST})"
```

---

## 2. 读取范围

- 从文件第一行开始读，跳过 shebang（`#!`）。
- 连续的 **注释行（`#` 开头）和空行** 都算脚本头；遇到 **第一行代码** 就停止。
  所以写在 `set -euo pipefail` 之后的 `@option` 不会被识别。
- 脚本头里可以有多段注释，中间用空行隔开也没关系。
- 只读文件前 64 KB。
- 不认识的 `@xxx` 标签会被忽略，普通注释也不受影响。

---

## 3. 标签

| 标签 | 作用 |
| --- | --- |
| `# @title 文本` | 表单标题；不写则显示文件名 |
| `# @description 文本` | 说明文字；可重复多行，按行拼接显示（别名 `@desc`） |
| `# @option ...` | 一个参数栏（别名 `@param`），语法见下 |

---

## 4. `@option` 语法

```text
# @option NAME TYPE "Label" [DEFAULT] [-- help text]
```

| 部分 | 说明 |
| --- | --- |
| `NAME` | 传给脚本的环境变量名：字母/数字/下划线，不能以数字开头 |
| `TYPE` | 参数类型，见下表 |
| `"Label"` | 参数栏显示名；含空格时加引号；省略则用 `NAME` |
| `DEFAULT` | 默认值，可省略；含空格时加引号 |
| `-- help` | `--`（前后有空格）之后的文字是参数栏下方的提示 |

- 双引号 `"..."` 和单引号 `'...'` 都可以；双引号内可用 `\"` 转义。
- 除去 `-- help` 部分，一行最多 4 个词（NAME TYPE Label DEFAULT），多了会报警告——通常是 Label 忘了加引号。

### 类型

| TYPE | 参数栏 | 传给脚本的值 | 默认值 |
| --- | --- | --- | --- |
| `string`（别名 `text`） | 文本框 | 原样 | 空 |
| `number`（别名 `int`） | 数字框 | 输入的数字；**可以留空，留空 = 不设置**（变量为空字符串） | 空 |
| `number:MIN..MAX` | 数字框，带范围检查；两端都可省略，如 `number:1..`、`number:..100` | 同上 | 空 |
| `bool`（别名 `boolean`） | 复选框 | `true` / `false` | `false`；默认值也可写 `yes/no/1/0/on/off` |
| `select:A\|B\|C`（别名 `choice`） | 下拉框 | 选中的那一项 | 第一项 |

- 选项里有空格时，把整个类型加引号：`"select:Fast mode|Safe mode"`。
- `select` 的默认值必须是其中一项。
- `select` 不支持空选项；需要“不设置”时可以加一个 `default` 之类的选项，在脚本里判断。

### 不能用作 NAME 的变量

`PATH` `HOME` `SHELL` `USER` `IFS` `ENV` `BASH_ENV` `PS4` `SHELLOPTS` `BASHOPTS`
`AMPHIX_PROVISION_DIR`，以及 `LD_*` `DYLD_*` `BASH_FUNC_*` 开头的名字。

### 写错时

格式错误的 `@option` 行不会生成参数栏，而是以 `line N: ...` 的黄色警告显示在表单下方，例如：

- 类型拼错：`unknown type "float"`
- `select` 默认值不在选项里
- 数字范围写反：`range 5..1 is empty`
- 同一个 NAME 写了两次

---

## 5. 运行环境

| 项目 | 说明 |
| --- | --- |
| 解释器 | `bash <脚本>`（不需要可执行权限） |
| 工作目录 | 脚本所在的文件夹 |
| 环境变量 | App 自身的环境 + 各参数值 + `AMPHIX_PROVISION_DIR`（脚本所在文件夹） |
| 标准输入 | **没有**（stdin 已关闭）：`read`、确认提示、`sudo` 输密码都会失败 |
| 输出 | stdout / stderr 实时显示，stderr 为红色 |
| 停止 | Stop 先向整个进程组发 `SIGTERM`，3 秒后仍未退出再发 `SIGKILL` |
| 参数值 | 按脚本记住上次填写的值；Run 时会重新读取脚本头并再次校验 |

---

## 6. 两种接入方式

### A. 新脚本：直接读环境变量

脚本本身就用环境变量，按第 1 节写即可。建议加默认值，方便在终端里单独运行：

```bash
PORT="${PORT:-/dev/ttyUSB0}"
```

### B. 已有的命令行脚本：加一段转换代码

已有脚本通常用命令行参数（`--flag`、`name:=value`、子命令）。不改原有逻辑，只在
`set -euo pipefail` 之后加一段转换代码，把环境变量转成原来的命令行参数：

- 只在 **从 App 启动（有 `AMPHIX_PROVISION_DIR`）且没有命令行参数** 时生效，终端里的用法完全不变。
- 用某个一定会传的参数（如 `*_COMMAND`）判断表单值是否存在。
- 参数名加统一前缀（如 `NSP_`、`SSD_`、`BUILD_`），避免和脚本内部变量或系统环境变量冲突。
- 打印一行 `[amphix] ...`，在输出里显示实际执行的命令。
- 留空的值不要传；只传对当前命令有意义的参数（很多脚本对多余参数会报错）。

---

## 7. 可复制的模板（方式 B）

```bash
#!/usr/bin/env bash
# my_tool.sh — 原有的用法说明保持不动
#
# Usage:
#   ./my_tool.sh <command> [name:=value ...]

# --- AmphiX Forge Provision form (parsed by the app; see the adapter below) -
# @title       My tool
# @description One-line summary of what the script does.
# @description Extra notes, e.g. "setup needs passwordless sudo".
#
# @option MY_COMMAND  "select:status|read|write|setup" "Command" status -- write uses the value below
# @option MY_VALUE    number:0..100     "Value"          -- write only. Empty = unchanged
# @option MY_VERBOSE  bool              "Verbose output" false
# @option MY_IFACE    string            "Interface"      can0

set -euo pipefail

# --- AmphiX Forge adapter ----------------------------------------------------
# The Provision page passes the @option values above as environment variables.
# When started from there with no arguments, turn them into the usual CLI
# arguments; command-line use is unchanged.
if (( $# == 0 )) && [[ -n "${AMPHIX_PROVISION_DIR:-}" && -n "${MY_COMMAND:-}" ]]; then
  _amphix_args=("${MY_COMMAND}")
  case "${MY_COMMAND}" in
    write)
      if [[ -z "${MY_VALUE:-}" ]]; then
        echo "ERROR: 'write' needs a value" >&2
        exit 1
      fi
      _amphix_args+=("value:=${MY_VALUE}")
      ;;
  esac
  [[ "${MY_VERBOSE:-}" == true ]] && _amphix_args+=(--verbose)
  _amphix_args+=("iface:=${MY_IFACE:-can0}")
  echo "[amphix] $(basename "$0") ${_amphix_args[*]}"
  set -- "${_amphix_args[@]}"
  unset _amphix_args
fi

# ... 原有的参数解析和逻辑，不需要修改 ...
```

常用的转换写法：

```bash
# bool -> 开关参数
[[ "${MY_FLAG:-}" == true ]] && _amphix_args+=(--flag)
# 默认勾选、取消勾选时才传的反向开关
[[ "${MY_SYMLINK:-true}" == false ]] && _amphix_args+=(--no-symlink-install)
# 可留空的数字 / 文本：有值才传
[[ -n "${MY_WORKERS:-}" ]] && _amphix_args+=(--parallel-workers "${MY_WORKERS}")
# 用空格分隔的额外参数（不支持引号）
if [[ -n "${MY_EXTRA:-}" ]]; then
  read -r -a _amphix_extra <<<"${MY_EXTRA}"
  _amphix_args+=("${_amphix_extra[@]}")
fi
# 参数可能为空时，配合 set -u 安全展开
set -- ${_amphix_args[@]+"${_amphix_args[@]}"}
```

---

## 8. 注意事项

- **不要破坏原有的帮助输出**。有些脚本用 `sed -n '2,42p' "$0"` 或 `sed -n '2,/^$/p' "$0"`
  打印开头注释作为帮助。把 AmphiX 的注释块放在原用法说明 **之后、隔一个空行**、
  `set -euo pipefail` 之前，帮助输出就不会变。改完用 `diff` 对比一下 `--help` 的输出。
- **没有终端输入**。需要确认的脚本要在转换代码里加 `-y` 这类非交互参数；
  需要 `sudo` 的步骤要求配置免密 sudo（或以 root 运行），在 `@description` 里写明。
- **没有 source 过的环境**。App 启动的 bash 不会读 `~/.bashrc`，需要 ROS 等环境时，
  加一个 setup 文件参数并在转换代码里 source：

  ```bash
  # @option BUILD_ROS_SETUP string "ROS setup file" /opt/ros/jazzy/setup.bash -- Empty = do not source
  if [[ -n "${BUILD_ROS_SETUP:-}" ]]; then
    set +u                       # ROS setup scripts reference unset variables
    source "${BUILD_ROS_SETUP}"
    set -u
  fi
  ```
- **`--cmake-args` 这类会吞掉后面所有参数的选项** 放在参数列表最后。
- **一直运行的命令**（monitor、candump 等）用 Stop 按钮结束。
- **脚本已经读取的环境变量**（如 `ASR_SDM_DEPENDENCY_DIR`）可以直接作为 `@option` 的 NAME，不需要转换。
  前提是脚本用 `${VAR:-默认值}` 读取，这样留空时仍走默认值。

---

## 9. 改完后的检查

```bash
bash -n my_tool.sh                                   # 语法检查
diff <(bash old/my_tool.sh --help) <(bash my_tool.sh --help)   # 帮助输出没变
```

然后在 App 的 Provision 页面选中脚本：确认表单下方没有黄色警告，
运行一次，看输出第一行的 `[amphix] ...` 是否是预期的命令。

已接入的参考脚本：

- `code/shell/acdc_nsp3200_config_script/nsp3200_can.sh`（子命令 + `name:=value`）
- `code/shell/voltage_current_sensor_ssd-250a-c_config_script/ssd-250a-c_can.sh`（同上，含 `apply` 无子命令模式）
- `code/asr_sdm_robo/setup-dev-env.sh`（`--flag` 开关 + 强制 `-y` + 直接读取的环境变量）
- `code/asr_sdm_robo/build_without_perception.sh`（source ROS + colcon 参数）
