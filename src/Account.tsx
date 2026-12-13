import { useState, useEffect, useRef } from "react";
import {
  Check,
  ChevronRight,
  Github,
  RefreshCw,
  ExternalLink,
  ArrowLeftRight,
  LoaderCircle,
} from "lucide-react";
import { call, key, app } from "./bridge";
import { copyToClipboard } from "./copy";
import { Avatar, go } from "./Pull";
import type { Account, Dashboard, LoginFlow } from "./types";

const deviceURL = "https://github.com/login/device";
const labels = {
  signedOut: "使用 GitHub 登录",
  missing: "安装 GitHub CLI",
  unavailable: "连接不可用",
  expired: "登录失效，重新授权",
  connected: "已连接",
};
export function AccountRow({
  account,
  data,
  busy,
  open,
  reload,
  warning,
}: {
  account?: Account;
  data?: Dashboard;
  busy: boolean;
  open: () => void;
  reload: () => void;
  warning: string;
}) {
  return (
    <div className="account-strip">
      {warning && <div className="hint warn">{warning}</div>}
      <div className="row">
        <button
          className="identity grow"
          disabled={!account}
          onClick={open}
          title={account?.login ? "管理 GitHub 账号" : "连接本机 GitHub CLI"}
        >
          {account?.login ? (
            data?.avatar ? (
              <img src={data.avatar} alt="" />
            ) : (
              <Avatar name={account.login} />
            )
          ) : (
            <Github />
          )}
          <span className="grow cut">
            {account?.login ||
              (account ? labels[account.state] : "正在检查登录…")}
          </span>
          <ChevronRight />
        </button>
        <button title="同步账号和 PR" disabled={busy} onClick={reload}>
          <RefreshCw className={busy ? "spin" : ""} />
        </button>
      </div>
    </div>
  );
}
export function AccountDialog({
  account,
  done,
}: {
  account: Account;
  done: () => void;
}) {
  const [flow, setFlow] = useState<LoginFlow>(),
    [message, setMessage] = useState(""),
    [pending, setPending] = useState(false),
    [target, choose] = useState(""),
    [copy, feedback] = useState("");
  const id = useRef(""),
    alive = useRef(true);
  const cancel = (id: string) =>
    call("login", { key, id, action: "cancel" }).catch(() => {});
  async function begin() {
    if (pending || flow) return;
    setPending(true);
    setMessage("");
    feedback("");
    try {
      const f = await call<LoginFlow>("login", { key, action: "begin" });
      if (!alive.current) {
        void cancel(f.id);
        return;
      }
      id.current = f.id;
      setFlow(f);
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  useEffect(() => {
    alive.current = true;
    if (account.state === "signedOut" && !account.users.length) void begin();
    return () => {
      alive.current = false;
      if (id.current) void cancel(id.current);
    };
  }, []);
  useEffect(() => {
    if (!flow) return;
    const previous = flow;
    const timer = setTimeout(
      async () => {
        try {
          const f = await call<LoginFlow>("login", {
            key,
            action: "poll",
            id: previous.id,
          });
          if (!alive.current) return;
          if (f.state === "done") {
            id.current = "";
            done();
            return;
          }
          if (f.state === "failed")
            throw Error("GitHub 授权已取消、超时或网络不可用，请重试。");
          setFlow(f);
          if (!previous.code && f.code && app.getHostCapabilities()?.openLinks)
            void go(deviceURL)?.catch(() => {});
        } catch (e) {
          if (!alive.current) return;
          void cancel(previous.id);
          id.current = "";
          setFlow(undefined);
          setMessage((e as Error).message);
        }
      },
      flow.code ? 2200 : 750,
    );
    return () => clearTimeout(timer);
  }, [flow]);
  async function switchTo() {
    setPending(true);
    setMessage("");
    try {
      await call("switch", { key, from: account.login, user: target });
      if (alive.current) done();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setPending(false);
    }
  }
  if (account.state === "missing")
    return (
      <>
        <p>未检测到 GitHub CLI。安装后重启 Antigravity，再点击同步。</p>
        <code>winget install --id GitHub.cli --source winget</code>
        {app.getHostCapabilities()?.openLinks && (
          <button
            className="primary"
            onClick={() => go("https://cli.github.com/")}
          >
            打开 GitHub CLI 官网 <ExternalLink />
          </button>
        )}
      </>
    );
  return (
    <>
      {message && (
        <p role="alert" className="red">
          {message}
        </p>
      )}
      {flow?.code ? (
        <>
          <p>
            在 GitHub 授权页输入下面的一次性验证码，确认账号后授权 GitHub
            CLI。请勿将验证码分享给他人。
          </p>
          <input
            readOnly
            className="device"
            aria-label="一次性验证码"
            value={flow.code}
            onFocus={(e) => e.target.select()}
            onClick={(e) => e.currentTarget.select()}
          />
          <button
            className="primary"
            onClick={async () => {
              if (await copyToClipboard(flow.code!)) {
                feedback("已复制");
              } else {
                document.querySelector<HTMLInputElement>(".device")?.select();
                feedback("请按 Ctrl+C 复制");
              }
            }}
          >
            {copy || "复制验证码"}
          </button>
          {app.getHostCapabilities()?.openLinks && (
            <button className="soft" onClick={() => go(deviceURL)}>
              打开 GitHub 授权页 <ExternalLink />
            </button>
          )}
          <code>{deviceURL}</code>
          <small className="row">
            <LoaderCircle className="spin" />
            等待浏览器确认，关闭此窗口将取消等待。
          </small>
        </>
      ) : flow || pending ? (
        <p className="row">
          <LoaderCircle className="spin" />
          {target ? "正在切换账号…" : "正在请求 GitHub 授权…"}
        </p>
      ) : target ? (
        <>
          <p>
            切换为 <strong>@{target}</strong> 后，本机使用 GitHub CLI
            的其他工具也将使用这个账号。当前 PR
            会关闭，已保存的批注会保留在原账号下。
          </p>
          <div className="row">
            <button onClick={() => choose("")}>返回</button>
            <span className="grow" />
            <button className="primary" onClick={switchTo}>
              确认切换
            </button>
          </div>
        </>
      ) : (
        <>
          {account.users.map((user) => (
            <button
              className="row account-option"
              key={user}
              disabled={user === account.login}
              onClick={() => choose(user)}
            >
              <Avatar name={user} />
              <strong className="cut grow">{user}</strong>
              {user === account.login ? <Check /> : <ArrowLeftRight />}
            </button>
          ))}
          <p>
            授权后会使用本机 GitHub CLI
            的当前账号。登录另一个账号也会改变其他共用 gh 的工具所使用的账号。
          </p>
          <button className="primary" onClick={begin}>
            <Github />
            {account.login ? "登录其他账号" : "使用 GitHub 登录"}
          </button>
          <small>
            也可以在终端运行 <code>gh auth login</code>，再回到工作台同步。
          </small>
        </>
      )}
    </>
  );
}
