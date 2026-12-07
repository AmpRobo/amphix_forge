# Provision 脚本开头写法（script header template）

在 AmphiX Forge 的 **Provision** 页面选中一个 `.sh` 脚本时，App 会读取脚本开头的注释，
生成标题、说明、一个 Command 下拉框和一组参数栏（放在 Run 栏下方）。

- **每切换一次 Command，App 都会从磁盘重新读取脚本头**，只显示这个命令用到的参数。
- 点击 Run 时，App 再读一次脚本头，按注释里写的规则拼出命令行
  （`bash 脚本 <命令> <参数...>`），没写 `arg:` 的参数以 **同名环境变量** 传入。

所以接入一个已有的命令行脚本 **只需要写注释，不需要改脚本代码**。

本文是写法说明和可直接复制的模板。解析代码在 [`shared/scriptHeader.ts`](shared/scriptHeader.ts)。

---

## 1. 最小示例

```bash
#!/usr/bin/env bash
# @title       Flash controller firmware
# @description Flashes the motor controller over serial.
#
# @command flash   "Flash firmware"   -- Writes and verifies the image
# @command erase   "Erase flash"
#
# @option port    select:/dev/ttyUSB0|/dev/ttyACM0  "Serial port"  /dev/ttyUSB0 arg:--port
# @option baud    number:9600..921600               "Baud rate"    115200 for:flash arg:--baud -- Must match the bootloader
# @option verify  bool                              "Verify after flashing" true for:flash arg:--verify
# @option HOST    string                            "Robot host"   "robot 1.local" -- Passed as $HOST

set -euo pipefail

echo "args: $*  host=${HOST}"
```

选 `flash` 时执行 `HOST='robot 1.local' bash flash.sh flash --port /dev/ttyUSB0 --baud 115200 --verify`；
选 `erase` 时只显示 Serial port 和 Robot host 两个参数。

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
| `# @command ...` | Command 下拉框的一项，语法见第 4 节 |
| `# @option ...` | 一个参数栏（别名 `@param`），语法见第 5 节 |

---

## 4. `@command` 语法

```text
# @command NAME ["Label"] [args:WORDS] [-- help text]
```

| 部分 | 说明 |
| --- | --- |
| `NAME` | 命令名，也是默认传给脚本的第一个参数（`bash 脚本 NAME ...`） |
| `"Label"` | 下拉框里 NAME 后面的说明；含空格时加引号；可省略 |
| `args:WORDS` | 用别的词代替 NAME 作为开头参数；**`args:` 后面什么都不写 = 不传子命令**；多个词要加引号：`args:"build --release"` |
| `-- help` | 选中这个命令时，下拉框下方显示的提示 |

- 第一个 `@command` 是默认命令；App 会记住每个脚本上次选的命令。
- 没有 `@command` 的脚本没有 Command 下拉框，所有参数都显示（旧写法，见第 7 节）。

## 5. `@option` 语法

```text
# @option NAME TYPE "Label" [DEFAULT] [for:..] [if:..] [required] [arg:..] [-- help text]
```

| 部分 | 说明 |
| --- | --- |
| `NAME` | 参数的标识：字母/数字/下划线，不能以数字开头。没写 `arg:` 时也是传给脚本的环境变量名 |
| `TYPE` | 参数类型，见下表 |
| `"Label"` | 参数栏显示名；含空格时加引号；省略则用 `NAME` |
| `DEFAULT` | 默认值，可省略；含空格时加引号 |
| `for:` `if:` `required` `arg:` | 写在 DEFAULT 之后，顺序随意，都可省略，见下 |
| `-- help` | `--`（前后有空格）之后的文字是参数栏下方的提示 |

- 双引号 `"..."` 和单引号 `'...'` 都可以；双引号内可用 `\"` 转义。
- 除去这些设置和 `-- help` 部分，一行最多 4 个词（NAME TYPE Label DEFAULT），多了会报警告——通常是 Label 忘了加引号。

### 属于哪些命令（`for:`）

| 写法 | 含义 |
| --- | --- |
| （不写） | 所有命令都有这个参数 |
| `for:a\|b` | 只有命令 `a`、`b` 有 |
| `for:!a\|b` | 除了 `a`、`b` 都有 |

切换命令时，App 重新读取脚本头，只显示属于当前命令的参数。不属于当前命令的参数
**不显示、不检查、不传给脚本**；上次填的值会保留，切回来时还在。

### 怎样传给脚本（`arg:`）

| 写法 | 填的值 | 传给脚本的参数 |
| --- | --- | --- |
| `arg:canid:={}` | `07` | `canid:=07`（`{}` 换成值） |
| `arg:--port` | `/dev/ttyUSB0` | `--port /dev/ttyUSB0`（没有 `{}` 时值作为下一个词） |
| `arg:"--workers {}"` | `4` | `--workers 4`（多个词要加引号） |
| `arg:--verbose`（bool） | 勾选 | `--verbose`；不勾选时不传 |
| `arg:!--no-symlink`（bool） | 不勾选 | `--no-symlink`；勾选时不传（反向开关） |
| （不写 `arg:`） | `x` | 环境变量 `NAME=x` |

- 留空的值不传。
- 参数按 `@option` 的先后顺序排在命令后面；会吞掉后面所有参数的选项（如 `--cmake-args`）写在最后。
- 值原样作为一个参数传入，不经过 shell，空格和引号都不会被拆开。

### 必填（`required`）

`required` 表示不能留空；`required:a|b` 表示只有命令 `a`、`b` 不能留空。留空时参数栏标红，Run 按钮不可用。

### 按其他参数的值显示（`if:`）

| 写法 | 显示条件 |
| --- | --- |
| `if:OTHER=a\|b` | 参数 OTHER 的值是 `a` 或 `b` |
| `if:OTHER!=a\|b` | 参数 OTHER 的值既不是 `a` 也不是 `b` |
| `if:OTHER=true` | bool 参数 OTHER 被勾选 |
| `if:OTHER=` | 参数 OTHER 为空 |

可以写多个 `if:`，全部成立才显示；和 `for:` 同时写时两者都要成立。隐藏的参数同样不检查、不传。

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
`AMPHIX_PROVISION_DIR` `SUDO_ASKPASS`，以及 `LD_*` `DYLD_*` `BASH_FUNC_*` 开头的名字。

### 写错时

格式错误的 `@command` / `@option` 行不会生效，而是以 `line N: ...` 的黄色警告显示在表单下方，例如：

- 类型拼错：`unknown type "float"`
- `select` 默认值不在选项里
- 数字范围写反：`range 5..1 is empty`
- 同一个 NAME 写了两次
- `for:` / `required:` 写了没有声明的命令：`for: ignored, "x" is not a @command`
- `if:` 引用了不存在的参数或不存在的选项：`if:X ignored, ...`

---

## 6. 运行环境

| 项目 | 说明 |
| --- | --- |
| 解释器 | `bash <脚本> <命令和参数>`（不需要可执行权限），参数由第 4、5 节的规则生成 |
| 工作目录 | 脚本所在的文件夹 |
| 环境变量 | App 自身的环境 + 没写 `arg:` 的参数值 + `AMPHIX_PROVISION_DIR`（脚本所在文件夹） |
| 标准输入 | **没有**（stdin 已关闭）：`read`、确认提示都会失败；`sudo` 的密码由 App 弹窗输入（见下） |
| sudo 密码 | `sudo` 要密码时，App 在任何页面弹出密码框；取消 = 这次 sudo 失败，输错 sudo 会再次弹出。密码只传给 sudo，不保存、不写日志 |
| 输出 | stdout / stderr 实时显示，stderr 为红色 |
| 停止 | Stop 先向整个进程组发 `SIGTERM`，3 秒后仍未退出再发 `SIGKILL` |
| 参数值 | 按脚本记住上次选的命令和填写的值；Run 时会重新读取脚本头并再次校验 |
| 输出第一行 | 实际执行的命令，如 `$ bash nsp3200_can.sh read canid:=00 iface:=can0` |

### sudo 密码弹窗的原理

每次运行，App 在一个私有临时目录（权限 0700）里准备：

- `SUDO_ASKPASS` 指向的小脚本：sudo 需要密码时调用它，它通知 App 弹窗，并从 FIFO 读回答案。
- `PATH` 最前面的 `sudo` 包装：给普通的 `sudo ...` 自动加上 `-A`，让它一定走弹窗。
  脚本用了 `sudo -S`（从 stdin 读密码）时不加，因为 sudo 不允许 `-A` 和 `-S` 同时使用。

脚本结束后临时目录会被删除。几点限制：

- 用绝对路径调用的 `/usr/bin/sudo` 不经过包装，只有在 sudo 自己决定使用 askpass 时才会弹窗；请直接写 `sudo`。
- `sudo -n` 仍然不会弹窗（直接失败），适合“有免密就用，没有就报错”的场景。
- Windows 上没有这个功能。
- Web 版通过 HTTP 访问且不是本机时，弹窗会提示密码以明文经过网络；远程使用请配 `--cert/--key` 启用 HTTPS。

---

## 7. 接入已有的命令行脚本（只写注释）

已有脚本通常用子命令和命令行参数（`--flag`、`name:=value`）。在原用法说明 **之后、隔一个空行**、
`set -euo pipefail` 之前加一段注释即可，脚本代码不用改：

```bash
#!/usr/bin/env bash
# my_tool.sh — 原有的用法说明保持不动
#
# Usage:
#   ./my_tool.sh status|write|setup [value:=N] [iface:=NAME] [--verbose]

# --- AmphiX Forge Provision form ---------------------------------------------
# @title       My tool
# @description One-line summary of what the script does.
#
# @command status  "Show status"
# @command write   "Write a value"   -- Stored in RAM
# @command setup   "Set up"          -- Runs sudo: the app asks for the password
#
# @option value    number:0..100 "Value"          for:write required arg:value:={}
# @option verbose  bool          "Verbose output" arg:--verbose
# @option iface    string        "Interface" can0 for:!setup arg:iface:={}

set -euo pipefail

# ... 原有的参数解析和逻辑，不需要修改 ...
```

选 `write`、Value 填 `42` 时，App 执行 `bash my_tool.sh write value:=42 iface:=can0`。

几种常见情况：

- **不带子命令的用法**（如 `./tool.sh value:=5`）：`# @command apply "Apply" args:`。
- **子命令和显示名不同**：`# @command flash "Flash" args:"flash --force"`。
- **脚本直接读环境变量**：不写 `arg:`，NAME 就是变量名，脚本用 `${VAR:-默认值}` 读取。
- **旧写法**：没有 `@command`、用一个 `select` 参数加脚本里的转换代码，仍然可以用，
  `if:` 可以按那个参数的值显示/隐藏其他参数。新脚本请用 `@command`。

---

## 8. 注意事项

- **没有终端输入**。需要确认的脚本要传 `-y` 这类非交互参数（可以直接写进 `args:`）；
  `sudo` 不需要额外处理：App 会弹窗要密码（原理见第 6 节后的说明）。
- **没有 source 过的环境**。App 启动的 bash 不会读 `~/.bashrc`。需要 ROS 等环境时，
  这是少数需要改脚本代码的情况：加一个 setup 文件参数（不写 `arg:`，以环境变量传入），在脚本里 source：

  ```bash
  # @option BUILD_ROS_SETUP string "ROS setup file" /opt/ros/jazzy/setup.bash -- Empty = do not source
  if [[ -n "${BUILD_ROS_SETUP:-}" ]]; then
    set +u                       # ROS setup scripts reference unset variables
    source "${BUILD_ROS_SETUP}"
    set -u
  fi
  ```
- **`--cmake-args` 这类会吞掉后面所有参数的选项**：把对应的 `@option` 写在最后。
- **一直运行的命令**（monitor、candump 等）用 Stop 按钮结束。
- **脚本已经读取的环境变量**（如 `ASR_SDM_DEPENDENCY_DIR`）可以直接作为 `@option` 的 NAME（不写 `arg:`）。
  前提是脚本用 `${VAR:-默认值}` 读取，这样留空时仍走默认值。
- **帮助输出**：有些脚本用 `sed -n '2,/^$/p' "$0"` 打印开头注释作为帮助。AmphiX 的注释块放在原用法说明
  之后、隔一个空行，帮助输出就不会变。

---

## 9. 改完后的检查

```bash
bash -n my_tool.sh                                   # 语法检查
diff <(bash old/my_tool.sh --help) <(bash my_tool.sh --help)   # 帮助输出没变（脚本有 --help 时）
```

然后在 App 的 Provision 页面选中脚本：确认表单下方没有黄色警告，逐个切换 Command
看显示的参数是否对，运行一次，看输出第一行的 `$ bash ...` 是否是预期的命令。

参考脚本（只写注释，没有转换代码）：

- `provision_scripts/nsp3200_can.sh`（子命令 + `name:=value`，`apply` 不带子命令，`required:commission`）
- `provision_scripts/ssd-250a-c_can.sh`（同上，`for:!setup`）
