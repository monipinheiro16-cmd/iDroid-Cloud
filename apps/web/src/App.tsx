import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { api, clearAuth, getToken, setRefresh, setToken } from "./lib/api";

type User = { id: string; email: string; displayName: string; emailVerifiedAt: string | null; storageUsed: string; storageQuota: string };

function Icon({ name }: { name: string }) {
  return <span className="icon" aria-hidden="true">{({ home:"⌂", devices:"◫", cloud:"☁", backup:"◷", bell:"♢", store:"▦", settings:"⚙" } as Record<string,string>)[name]}</span>;
}

function Shell({ children }: { children: ReactNode }) {
  const location = useLocation();
  const links = [
    ["/dashboard","home","Painel"],["/devices","devices","Dispositivos"],["/cloud","cloud","Armazenamento"],
    ["/backups","backup","Backups"],["/notifications","bell","Notificações"],["/store","store","Loja"],["/settings","settings","Configurações"]
  ];
  return <div className="shell">
    <aside><Link className="brand" to="/dashboard"><span className="brand-mark">iD</span><b>iDroid Cloud</b></Link>
      <nav>{links.map(([to, icon, label]) => <Link key={to} className={location.pathname === to ? "active" : ""} to={to}><Icon name={icon}/>{label}</Link>)}</nav>
      <button className="logout" onClick={() => { clearAuth(); window.location.href = "/login"; }}>Sair</button>
    </aside>
    <main>{children}</main>
  </div>;
}

function Guard({ children }: { children: ReactNode }) {
  return getToken() ? <Shell>{children}</Shell> : <Navigate to="/login" replace />;
}

function AuthPage({ mode }: { mode: "login" | "register" }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError(""); setBusy(true);
    const form = new FormData(e.currentTarget);
    try {
      const body: Record<string, string> = {};
      form.forEach((value, key) => body[key] = String(value));
      const data = await api(`/auth/${mode}`, { method: "POST", body: JSON.stringify(body) });
      setToken(data.accessToken); setRefresh(data.refreshToken);
      window.location.href = "/dashboard";
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  return <div className="auth-page"><form className="auth-card" onSubmit={submit}>
    <Link className="brand auth-brand" to="/"><span className="brand-mark">iD</span><b>iDroid Cloud</b></Link>
    <h1>{mode === "login" ? "Bem-vindo de volta" : "Crie sua conta iDroid"}</h1>
    {mode === "register" && <label>Nome completo<input name="displayName" required minLength={2} placeholder="Seu nome" /></label>}
    <label>E-mail<input name="email" type="email" required placeholder="voce@exemplo.com" /></label>
    <label>Senha<input name="password" type="password" required minLength={10} placeholder="Mínimo de 10 caracteres" /></label>
    {error && <div className="alert">{error}</div>}
    <button className="primary" disabled={busy}>{busy ? "Aguarde..." : mode === "login" ? "Entrar" : "Criar conta"}</button>
    <p className="muted">{mode === "login" ? "Novo no iDroid Cloud?" : "Já possui uma conta?"} <Link to={mode === "login" ? "/register" : "/login"}>{mode === "login" ? "Criar conta" : "Entrar"}</Link></p>
  </form></div>;
}

function useUser() {
  const [user, setUser] = useState<User|null>(null);
  useEffect(() => { api("/account").then(setUser).catch(() => clearAuth()); }, []);
  return user;
}

function Dashboard() {
  const user = useUser();
  const [devices, setDevices] = useState<any[]>([]);
  const [backups, setBackups] = useState<any[]>([]);
  useEffect(() => { api("/devices").then(setDevices).catch(() => {}); api("/backups").then(setBackups).catch(() => {}); }, []);
  const used = Number(user?.storageUsed || 0), quota = Number(user?.storageQuota || 1);
  return <><header><div><p className="eyebrow">Visão geral</p><h1>Olá, {user?.displayName || "usuário"}</h1></div></header>
    <section className="stats">
      <article><span>Armazenamento</span><strong>{formatBytes(used)}</strong><div className="progress"><i style={{width:`${Math.min(100, used/quota*100)}%`}} /></div></article>
      <article><span>Dispositivos</span><strong>{devices.length}</strong><small>{devices.filter(d=>d.active).length} ativos</small></article>
      <article><span>Backups</span><strong>{backups.length}</strong><small>histórico remoto</small></article>
    </section>
  </>;
}

function formatBytes(bytes: number) {
  if (!bytes) return "0 B";
  const units = ["B","KB","MB","GB","TB"], i = Math.min(units.length-1, Math.floor(Math.log(bytes)/Math.log(1024)));
  return `${(bytes/1024**i).toFixed(i ? 1 : 0)} ${units[i]}`;
}

function Devices() {
  const [devices,setDevices]=useState<any[]>([]);
  const [form,setForm]=useState(false);
  async function load(){setDevices(await api("/devices"))}
  useEffect(()=>{load()},[]);
  async function create(e:FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f=new FormData(e.currentTarget);
    await api("/activation/register",{method:"POST",body:JSON.stringify({name:f.get("name"),platform:f.get("platform"),model:f.get("model"),osVersion:f.get("osVersion")})});
    setForm(false); load();
  }
  return <><header><div><p className="eyebrow">iDroid Devices</p><h1>Dispositivos</h1></div><button className="primary" onClick={()=>setForm(!form)}>Adicionar dispositivo</button></header>
    {form && <form className="panel form-row" onSubmit={create}><input name="name" placeholder="Nome" required/><input name="platform" placeholder="Plataforma" required/><input name="model" placeholder="Modelo"/><input name="osVersion" placeholder="Versão"/><button className="primary">Registrar</button></form>}
    <div className="card-grid">{devices.map(d=><article className="panel" key={d.id}><div className="card-head"><b>{d.name}</b><span className={d.active?"status":"status off"}>{d.active?"Ativo":"Inativo"}</span></div><p>{d.platform} · {d.model||"Modelo não informado"}</p><small>Chave: {d.activationKey}</small><div className="card-actions"><button onClick={async()=>{await api(`/devices/${d.id}`,{method:"PATCH",body:JSON.stringify({active:!d.active})});load()}}>{d.active?"Desativar":"Ativar"}</button><button className="danger" onClick={async()=>{await api(`/devices/${d.id}`,{method:"DELETE"});load()}}>Remover</button></div></article>)}</div>
  </>;
}

function Cloud() {
  const [files,setFiles]=useState<any[]>([]);
  async function load(){setFiles(await api("/files"))}
  useEffect(()=>{load()},[]);
  async function folder(){const name=prompt("Nome da pasta");if(name)await api("/files/folders",{method:"POST",body:JSON.stringify({name})});load()}
  async function upload(e:FormEvent<HTMLFormElement>){const f=new FormData(e.currentTarget);if(f.has("file"))await api("/files/upload",{method:"POST",body:f});load();e.currentTarget.reset()}
  return <><header><div><p className="eyebrow">iDroid Cloud</p><h1>Armazenamento</h1></div><button className="secondary" onClick={folder}>Nova pasta</button></header>
    <form className="upload panel" onSubmit={upload}><input name="file" type="file" required/><button className="primary">Enviar</button></form>
    <div className="file-list panel">{files.map(f=><div className="file-row" key={f.id}><b>{f.isFolder?"▣ ":"▤ "}{f.name}</b><span>{f.isFolder?"Pasta":formatBytes(Number(f.size))}</span>{!f.isFolder&&<a href={`/api/files/${f.id}/download?token=${getToken()}`} download>Baixar</a>}<button className="danger" onClick={async()=>{await api(`/files/${f.id}`,{method:"DELETE"});load()}}>Excluir</button></div>)}</div>
  </>;
}

function Backups() {
  const [items,setItems]=useState<any[]>([]);
  async function load(){setItems(await api("/backups"))}useEffect(()=>{load()},[]);
  async function create(){await api("/backups",{method:"POST",body:JSON.stringify({name:`Backup ${new Date().toLocaleString("pt-BR")}`})});load()}
  return <><header><div><p className="eyebrow">iDroid Backup</p><h1>Backups</h1></div><button className="primary" onClick={create}>Criar backup</button></header>
    <div className="file-list panel">
      {items.map((b) => (
        <div className="file-row" key={b.id}>
          <b>{b.name}</b>
          <span>{formatBytes(Number(b.size))}</span>
          <button onClick={async () => {
            const r = await api(`/backups/${b.id}/restore`, { method:"POST" });
            alert(`${r.restored} arquivos restaurados`);
          }}>Restaurar</button>
          <a href={`/api/backups/${b.id}/download?token=${getToken()}`} download>Baixar</a>
        </div>
      ))}
    </div>
  </>;
}

function Notifications() {
  const [items,setItems]=useState<any[]>([]);
  async function load(){setItems(await api("/notifications"))}useEffect(()=>{load()},[]);
  return <><header><div><p className="eyebrow">iDroid Push</p><h1>Notificações</h1></div><button className="secondary" onClick={async()=>{await api("/push/test",{method:"POST"});load()}}>Enviar teste</button></header>
    <div className="timeline panel">{items.map(n=><article className={!n.readAt?"unread":""} key={n.id}><b>{n.title}</b><p>{n.body}</p><small>{new Date(n.createdAt).toLocaleString("pt-BR")}</small></article>)}</div>
  </>;
}

function Store() {
  const [items,setItems]=useState<any[]>([]);
  useEffect(()=>{api("/store/apps").then(setItems).catch(()=>setItems([]))},[]);
  return <><header><div><p className="eyebrow">iDroid Store</p><h1>Aplicativos</h1></div></header>
    <div className="card-grid">{items.map(app=><article className="panel app-card" key={app.id}><div className="app-icon">{app.name.slice(0,1)}</div><b>{app.name}</b><p>{app.description}</p><div className="card-actions"><span>v{app.version}</span>{app.packagePath&&<a className="button" href={`/api/store/apps/${app.slug}/download?token=${getToken()}`}>Baixar</a>}</div></article>)}</div>
  </>;
}

function Settings() {
  const user=useUser();
  const [message,setMessage]=useState("");
  async function save(e:FormEvent<HTMLFormElement>){e.preventDefault();const f=new FormData(e.currentTarget);await api("/account",{method:"PATCH",body:JSON.stringify({displayName:f.get("displayName")})});setMessage("Alterações salvas")}
  return <><header><div><p className="eyebrow">Conta iDroid</p><h1>Configurações</h1></div></header>
    <form className="panel settings-form" onSubmit={save}><label>Nome<input name="displayName" defaultValue={user?.displayName||""}/></label><label>E-mail<input value={user?.email||""} readOnly/></label><button className="primary">Salvar</button>{message&&<div className="success">{message}</div>}</form>
  </>;
}

export default function App() {
  return <Routes>
    <Route path="/" element={<Navigate to={getToken()?"/dashboard":"/login"} replace/>}/>
    <Route path="/login" element={<AuthPage mode="login"/>}/><Route path="/register" element={<AuthPage mode="register"/>}/>
    <Route path="/dashboard" element={<Guard><Dashboard/></Guard>}/><Route path="/devices" element={<Guard><Devices/></Guard>}/>
    <Route path="/cloud" element={<Guard><Cloud/></Guard>}/><Route path="/backups" element={<Guard><Backups/></Guard>}/>
    <Route path="/notifications" element={<Guard><Notifications/></Guard>}/><Route path="/store" element={<Guard><Store/></Guard>}/>
    <Route path="/settings" element={<Guard><Settings/></Guard>}/>
  </Routes>;
}
