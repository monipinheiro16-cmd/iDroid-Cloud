import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { api, clearAuth, download, getToken, setRefresh, setToken } from "./lib/api";

type User = { id: string; email: string; displayName: string; emailVerifiedAt: string | null; storageUsed: string; storageQuota: string };

function Icon({ name }: { name: string }) {
  return <span className="icon" aria-hidden="true">{({ home:"⌂", devices:"◫", cloud:"☁", backup:"◷", bell:"♢", store:"▦", settings:"⚙" } as Record<string,string>)[name]}</span>;
}

function Shell({ children }: { children: ReactNode }) {
  const location = useLocation();
  const links = [
    ["/dashboard","home","Painel"],["/devices","devices","Dispositivos"],["/cloud","cloud","Armazenamento"],
    ["/backups","backup","Backups"],["/sync","backup","Sincronização"],["/notifications","bell","Notificações"],
    ["/store","store","Loja"],["/settings","settings","Configurações"]
  ];
  return <div className="shell">
    <aside><Link className="brand" to="/dashboard"><span className="brand-mark">iD</span><b>iDroid Cloud</b></Link>
      <nav>{links.map(([to, icon, label]) => <Link key={to} className={location.pathname === to ? "active" : ""} to={to}><Icon name={icon}/>{label}</Link>)}</nav>
      <button className="logout" onClick={async () => {
        const refreshToken=localStorage.getItem("idroid.refresh");
        if(refreshToken) await api("/auth/logout",{method:"POST",body:JSON.stringify({refreshToken})}).catch(()=>undefined);
        clearAuth(); window.location.href = "/login";
      }}>Sair</button>
    </aside>
    <main>{children}</main>
  </div>;
}

function Guard({ children }: { children: ReactNode }) {
  return getToken() ? <Shell>{children}</Shell> : <Navigate to="/login" replace />;
}

function AuthPage({ mode }: { mode: "login" | "register" }) {
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setError(""); setBusy(true);
    const form = new FormData(e.currentTarget);
    try {
      const body: Record<string, string> = {};
      form.forEach((value, key) => body[key] = String(value));
      const data = await api(`/auth/${mode}`, { method: "POST", body: JSON.stringify(body) });
      setToken(data.accessToken); setRefresh(data.refreshToken);
      if (mode === "register" && !data.emailSent) {
        setNotice("Conta criada. O envio de e-mail está desativado; configure SMTP para verificar o endereço.");
        return;
      }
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
    {notice && <div className="notice">{notice} <Link to="/dashboard">Abrir painel</Link></div>}
    <button className="primary" disabled={busy}>{busy ? "Aguarde..." : mode === "login" ? "Entrar" : "Criar conta"}</button>
    {mode === "login" && <p className="muted"><Link to="/forgot-password">Esqueci minha senha</Link></p>}
    <p className="muted">{mode === "login" ? "Novo no iDroid Cloud?" : "Já possui uma conta?"} <Link to={mode === "login" ? "/register" : "/login"}>{mode === "login" ? "Criar conta" : "Entrar"}</Link></p>
  </form></div>;
}

function RecoveryPage({ reset = false }: { reset?: boolean }) {
  const [params] = useLocationSearch();
  const token = params.get("token") || "";
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); setMessage(""); setError("");
    const form = new FormData(e.currentTarget);
    try {
      if (reset) {
        await api("/auth/reset-password", { method:"POST", body:JSON.stringify({ token, password:form.get("password") }) });
        setMessage("Senha atualizada. Entre com sua nova senha.");
      } else {
        await api("/auth/forgot-password", { method:"POST", body:JSON.stringify({ email:form.get("email") }) });
        setMessage("Se a conta existir, as instruções de recuperação foram enviadas.");
      }
    } catch (reason) { setError((reason as Error).message); }
  }
  return <div className="auth-page"><form className="auth-card" onSubmit={submit}>
    <Link className="brand auth-brand" to="/login"><span className="brand-mark">iD</span><b>iDroid Cloud</b></Link>
    <h1>{reset ? "Redefinir senha" : "Recuperar senha"}</h1>
    {reset ? <label>Nova senha<input name="password" type="password" required minLength={10}/></label>
      : <label>E-mail<input name="email" type="email" required/></label>}
    {message && <div className="notice">{message}</div>}{error && <div className="alert">{error}</div>}
    <button className="primary">{reset ? "Atualizar senha" : "Enviar instruções"}</button>
    <p className="muted"><Link to="/login">Voltar para entrar</Link></p>
  </form></div>;
}

function VerifyEmailPage() {
  const [params] = useLocationSearch();
  const token = params.get("token") || "";
  const [message,setMessage] = useState(token ? "Verificando seu endereço..." : "Link de verificação inválido.");
  useEffect(() => {
    if (!token) return;
    api("/auth/verify-email", {method:"POST",body:JSON.stringify({token})})
      .then(() => setMessage("E-mail verificado com sucesso."))
      .catch(error => setMessage((error as Error).message));
  }, [token]);
  return <div className="auth-page"><div className="auth-card"><h1>Verificação de e-mail</h1><p>{message}</p><Link to="/dashboard">Continuar</Link></div></div>;
}

function useLocationSearch() {
  const location = useLocation();
  return [new URLSearchParams(location.search)] as const;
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
  const [error,setError]=useState("");
  const load=useCallback(async()=>{try{const [currentDevices,currentBackups]=await Promise.all([api("/devices"),api("/backups")]);setDevices(currentDevices);setBackups(currentBackups)}catch(e){setError((e as Error).message)}},[]);
  useEffect(() => { void load(); }, [load]);
  const used = Number(user?.storageUsed || 0), quota = Number(user?.storageQuota || 1);
  return <><header><div><p className="eyebrow">Visão geral</p><h1>Olá, {user?.displayName || "usuário"}</h1></div></header>
    {error&&<div className="alert">{error}</div>}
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
  const [error,setError]=useState("");
  const load=useCallback(async()=>{try{setDevices(await api("/devices"))}catch(e){setError((e as Error).message)}},[]);
  useEffect(()=>{void load()},[load]);
  async function create(e:FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f=new FormData(e.currentTarget);
    try {await api("/activation/register",{method:"POST",body:JSON.stringify({name:f.get("name"),platform:f.get("platform"),model:f.get("model"),osVersion:f.get("osVersion")})});setForm(false);load()}
    catch(reason){setError((reason as Error).message)}
  }
  return <><header><div><p className="eyebrow">iDroid Devices</p><h1>Dispositivos</h1></div><button className="primary" onClick={()=>setForm(!form)}>Adicionar dispositivo</button></header>
    {form && <form className="panel form-row" onSubmit={create}><input name="name" placeholder="Nome" required/><input name="platform" placeholder="Plataforma" required/><input name="model" placeholder="Modelo"/><input name="osVersion" placeholder="Versão"/><button className="primary">Registrar</button></form>}
    {error&&<div className="alert">{error}</div>}
    <div className="card-grid">{devices.map(d=><article className="panel" key={d.id}><div className="card-head"><b>{d.name}</b><span className={d.active?"status":"status off"}>{d.active?"Ativo":"Inativo"}</span></div><p>{d.platform} · {d.model||"Modelo não informado"}</p><small>Chave: {d.activationKey}</small><div className="card-actions"><button onClick={async()=>{try{await api(`/devices/${d.id}`,{method:"PATCH",body:JSON.stringify({active:!d.active})});load()}catch(e){setError((e as Error).message)}}}>{d.active?"Desativar":"Ativar"}</button><button className="danger" onClick={async()=>{try{await api(`/devices/${d.id}`,{method:"DELETE"});load()}catch(e){setError((e as Error).message)}}}>Remover</button></div></article>)}</div>
  </>;
}

function Cloud() {
  const [files,setFiles]=useState<any[]>([]);
  const [parentId,setParentId]=useState<string|null>(null);
  const [trashed,setTrashed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const load=useCallback(async()=>{setBusy(true);setError("");try{setFiles(await api(`/files?${trashed?"trashed=true&":""}${parentId?`parentId=${encodeURIComponent(parentId)}`:""}`))}catch(e){setError((e as Error).message)}finally{setBusy(false)}},[parentId,trashed]);
  useEffect(()=>{void load()},[load]);
  async function folder(){const name=prompt("Nome da pasta");if(name)try{await api("/files/folders",{method:"POST",body:JSON.stringify({name,parentId})});load()}catch(e){setError((e as Error).message)}}
  async function upload(e:FormEvent<HTMLFormElement>){e.preventDefault();const form=e.currentTarget;const f=new FormData(form);if(parentId)f.set("parentId",parentId);try{await api("/files/upload",{method:"POST",body:f});form.reset();load()}catch(e){setError((e as Error).message)}}
  return <><header><div><p className="eyebrow">iDroid Cloud</p><h1>Armazenamento</h1></div><div className="header-actions"><button className="secondary" onClick={()=>setTrashed(!trashed)}>{trashed?"Arquivos":"Lixeira"}</button>{!trashed&&<button className="secondary" onClick={folder}>Nova pasta</button>}</div></header>
    {!trashed&&<form className="upload panel" onSubmit={upload}><input name="file" type="file" required/><button className="primary" disabled={busy}>Enviar</button></form>}
    {parentId&&!trashed&&<button className="secondary" onClick={()=>setParentId(null)}>Voltar à raiz</button>}
    {error&&<div className="alert">{error}</div>}{busy&&<p className="muted">Carregando arquivos...</p>}
    <div className="file-list panel">{files.map(f=><div className="file-row" key={f.id}><b>{f.isFolder?"▣ ":"▤ "}{f.name}</b><span>{f.isFolder?"Pasta":formatBytes(Number(f.size))}</span>{f.isFolder&&!trashed&&<button onClick={()=>setParentId(f.id)}>Abrir</button>}{!f.isFolder&&!trashed&&<button onClick={async()=>{try{await download(`/files/${f.id}/download`,f.name)}catch(e){setError((e as Error).message)}}}>Baixar</button>}{trashed&&<button onClick={async()=>{try{await api(`/files/${f.id}/recover`,{method:"POST"});load()}catch(e){setError((e as Error).message)}}}>Restaurar</button>}<button className="danger" onClick={async()=>{try{await api(`/files/${f.id}`,{method:"DELETE"});load()}catch(e){setError((e as Error).message)}}}>Excluir</button></div>)}</div>
  </>;
}

function Backups() {
  const [items,setItems]=useState<any[]>([]);
  const [error,setError]=useState("");
  const load=useCallback(async()=>{try{setItems(await api("/backups"))}catch(e){setError((e as Error).message)}},[]);
  useEffect(()=>{void load()},[load]);
  async function create(){setError("");try{await api("/backups",{method:"POST",body:JSON.stringify({name:`Backup ${new Date().toLocaleString("pt-BR")}`})});load()}catch(e){setError((e as Error).message)}}
  return <><header><div><p className="eyebrow">iDroid Backup</p><h1>Backups</h1></div><button className="primary" onClick={create}>Criar backup</button></header>
    {error&&<div className="alert">{error}</div>}
    <div className="file-list panel">
      {items.map((b) => (
        <div className="file-row" key={b.id}>
          <b>{b.name}</b>
          <span>{formatBytes(Number(b.size))}</span>
          <button onClick={async () => {
            try {const r = await api(`/backups/${b.id}/restore`, { method:"POST" });alert(`${r.restored} arquivos restaurados`)}
            catch(e){setError((e as Error).message)}
          }}>Restaurar</button>
          <button onClick={async()=>{try{await download(`/backups/${b.id}/download`,`${b.name}.tar.gz`)}catch(e){setError((e as Error).message)}}}>Baixar</button>
        </div>
      ))}
    </div>
  </>;
}

function Notifications() {
  const [items,setItems]=useState<any[]>([]);
  const [subscriptions,setSubscriptions]=useState<any[]>([]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const load=useCallback(async()=>{try{const [notifications,registered]=await Promise.all([api("/notifications"),api("/push/subscriptions")]);setItems(notifications);setSubscriptions(registered)}catch(e){setError((e as Error).message)}},[]);
  useEffect(()=>{void load()},[load]);
  async function enablePush(){
    setError("");setBusy(true);
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) throw new Error("Este navegador não oferece suporte a Web Push.");
      const {publicKey}=await api("/push/public-key");
      if(!publicKey) throw new Error("VAPID não está configurado no servidor.");
      const permission=await Notification.requestPermission();
      if(permission!=="granted") throw new Error("A permissão de notificações não foi concedida.");
      const registration=await navigator.serviceWorker.register("/sw.js");
      const current=await registration.pushManager.getSubscription();
      const subscription=current||await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:decodePushKey(publicKey)});
      await api("/push/subscriptions",{method:"POST",body:JSON.stringify(subscription.toJSON())});
      await load();
    } catch(e){setError((e as Error).message)} finally{setBusy(false)}
  }
  async function disablePush(id:string){
    try {const registration=await navigator.serviceWorker.getRegistration("/");const subscription=await registration?.pushManager.getSubscription();await subscription?.unsubscribe();await api(`/push/subscriptions/${id}`,{method:"DELETE"});await load()}
    catch(e){setError((e as Error).message)}
  }
  async function testPush(){try{const result=await api("/push/test",{method:"POST"});setError(`Entregues: ${result.deliveredTo}; falhas: ${result.failed}`);load()}catch(e){setError((e as Error).message)}}
  return <><header><div><p className="eyebrow">iDroid Push</p><h1>Notificações</h1></div><div className="header-actions"><button className="secondary" disabled={busy} onClick={enablePush}>{busy?"Ativando...":"Ativar neste navegador"}</button><button className="primary" onClick={testPush}>Enviar teste</button></div></header>
    {error&&<div className="notice">{error}</div>}
    <div className="panel settings-form"><h2>Inscrições neste dispositivo/conta</h2>{subscriptions.length?subscriptions.map(s=><div className="file-row" key={s.id}><span>{new URL(s.endpoint).hostname} · {new Date(s.createdAt).toLocaleDateString("pt-BR")}</span><button className="danger" onClick={()=>disablePush(s.id)}>Remover</button></div>):<p className="muted">Nenhum navegador inscrito.</p>}</div>
    <div className="timeline panel">{items.map(n=><article className={!n.readAt?"unread":""} key={n.id}><b>{n.title}</b><p>{n.body}</p><small>{new Date(n.createdAt).toLocaleString("pt-BR")}</small>{!n.readAt&&<button onClick={async()=>{try{await api(`/notifications/${n.id}/read`,{method:"POST"});load()}catch(e){setError((e as Error).message)}}}>Marcar como lida</button>}</article>)}</div>
  </>;
}

function decodePushKey(value:string) {
  const base64=value.replace(/-/g,"+").replace(/_/g,"/");
  const raw=atob(base64.padEnd(Math.ceil(base64.length/4)*4,"="));
  return Uint8Array.from(raw,character=>character.charCodeAt(0));
}

function Store() {
  const [items,setItems]=useState<any[]>([]);
  const [error,setError]=useState("");
  const load=useCallback(async()=>{try{setItems(await api("/store/apps"))}catch(e){setError((e as Error).message)}},[]);
  useEffect(()=>{void load()},[load]);
  async function publish(e:FormEvent<HTMLFormElement>){e.preventDefault();const form=e.currentTarget;const data=new FormData(form);try{const packageFile=data.get("package");if(!(packageFile instanceof File))throw new Error("Selecione o pacote do aplicativo.");const app=await api("/store/apps",{method:"POST",body:JSON.stringify({slug:data.get("slug"),name:data.get("name"),description:data.get("description"),version:data.get("version"),published:false})});const upload=new FormData();upload.set("package",packageFile);upload.set("version",String(data.get("version")));await api(`/store/apps/${app.slug}/package`,{method:"POST",body:upload});await api(`/store/apps/${app.slug}`,{method:"PATCH",body:JSON.stringify({published:true})});form.reset();load()}catch(e){setError((e as Error).message)}}
  return <><header><div><p className="eyebrow">iDroid Store</p><h1>Aplicativos</h1></div></header>
    <form className="panel settings-form" onSubmit={publish}><h2>Publicar aplicativo</h2><label>Slug<input name="slug" required pattern="[a-z0-9-]+" placeholder="meu-app"/></label><label>Nome<input name="name" required/></label><label>Descrição<input name="description" required/></label><label>Versão<input name="version" required pattern="\\d+\\.\\d+\\.\\d+" defaultValue="1.0.0"/></label><label>Pacote<input name="package" type="file" required/></label><button className="primary">Publicar pacote</button></form>
    {error&&<div className="alert">{error}</div>}
    <div className="card-grid">{items.map(app=><article className="panel app-card" key={app.id}><div className="app-icon">{app.name.slice(0,1)}</div><b>{app.name}</b><p>{app.description}</p><div className="card-actions"><span>v{app.version}</span>{app.packageSha&&<button className="button" onClick={async()=>{try{await download(`/store/apps/${app.slug}/download`,`${app.slug}-${app.version}.package`)}catch(e){setError((e as Error).message)}}}>Baixar</button>}</div></article>)}</div>
  </>;
}

function Sync() {
  const [items,setItems]=useState<any[]>([]);
  const [key,setKey]=useState("");
  const [value,setValue]=useState("{}");
  const [error,setError]=useState("");
  const load=useCallback(async()=>{try{setItems(await api("/sync"))}catch(e){setError((e as Error).message)}},[]);
  useEffect(()=>{void load()},[load]);
  async function save(e:FormEvent<HTMLFormElement>){e.preventDefault();setError("");try{const current=items.find(item=>item.key===key);await api(`/sync/${encodeURIComponent(key)}`,{method:"PUT",body:JSON.stringify({value:JSON.parse(value),revision:current?.revision})});await load()}catch(e){setError((e as Error).message)}}
  return <><header><div><p className="eyebrow">iDroid Sync</p><h1>Sincronização</h1></div></header>
    <form className="panel settings-form" onSubmit={save}><label>Chave<input value={key} onChange={e=>setKey(e.target.value)} required/></label><label>Dados JSON<textarea value={value} onChange={e=>setValue(e.target.value)} rows={6}/></label><button className="primary">Sincronizar</button></form>
    {error&&<div className="alert">{error}</div>}
    <div className="file-list panel">{items.map(item=><div className="file-row" key={item.id}><button onClick={()=>{setKey(item.key);setValue(JSON.stringify(item.value,null,2))}}>{item.key}</button><span>rev. {item.revision}</span><button onClick={async()=>{try{const history=await api(`/sync/${encodeURIComponent(item.key)}/history`);alert(JSON.stringify(history,null,2))}catch(e){setError((e as Error).message)}}}>Histórico</button></div>)}</div>
  </>;
}

function Settings() {
  const user=useUser();
  const [message,setMessage]=useState("");
  const [sessions,setSessions]=useState<any[]>([]);
  async function save(e:FormEvent<HTMLFormElement>){e.preventDefault();const f=new FormData(e.currentTarget);try{await api("/account",{method:"PATCH",body:JSON.stringify({displayName:f.get("displayName")})});setMessage("Alterações salvas")}catch(e){setMessage((e as Error).message)}}
  const loadSessions=useCallback(async()=>{try{setSessions(await api("/sessions"))}catch(e){setMessage((e as Error).message)}},[]);
  useEffect(()=>{void loadSessions()},[loadSessions]);
  return <><header><div><p className="eyebrow">Conta iDroid</p><h1>Configurações</h1></div></header>
    <form key={user?.id} className="panel settings-form" onSubmit={save}><label>Nome<input name="displayName" defaultValue={user?.displayName||""}/></label><label>E-mail<input value={user?.email||""} readOnly/></label><p>{user?.emailVerifiedAt?"E-mail verificado":"E-mail ainda não verificado"}</p>{user&&!user.emailVerifiedAt&&<button type="button" className="secondary" onClick={async()=>{try{const result=await api("/auth/resend-verification",{method:"POST"});setMessage(result.emailSent?"Link de verificação enviado.":"Configure SMTP para enviar o link.")}catch(e){setMessage((e as Error).message)}}}>Reenviar verificação</button>}<button className="primary">Salvar</button>{message&&<div className="success">{message}</div>}</form>
    <section className="panel settings-form"><h2>Sessões</h2>{sessions.map(session=><div className="file-row" key={session.id}><span>{session.userAgent||"Cliente"} · {new Date(session.createdAt).toLocaleDateString("pt-BR")}</span><button className="danger" onClick={async()=>{try{await api(`/sessions/${session.id}`,{method:"DELETE"});setSessions(current=>current.filter(s=>s.id!==session.id))}catch(e){setMessage((e as Error).message)}}}>Revogar</button></div>)}</section>
  </>;
}

export default function App() {
  return <Routes>
    <Route path="/" element={<Navigate to={getToken()?"/dashboard":"/login"} replace/>}/>
    <Route path="/login" element={<AuthPage mode="login"/>}/><Route path="/register" element={<AuthPage mode="register"/>}/>
    <Route path="/forgot-password" element={<RecoveryPage/>}/><Route path="/reset-password" element={<RecoveryPage reset/>}/>
    <Route path="/verify-email" element={<VerifyEmailPage/>}/>
    <Route path="/dashboard" element={<Guard><Dashboard/></Guard>}/><Route path="/devices" element={<Guard><Devices/></Guard>}/>
    <Route path="/cloud" element={<Guard><Cloud/></Guard>}/><Route path="/backups" element={<Guard><Backups/></Guard>}/>
    <Route path="/sync" element={<Guard><Sync/></Guard>}/><Route path="/notifications" element={<Guard><Notifications/></Guard>}/><Route path="/store" element={<Guard><Store/></Guard>}/>
    <Route path="/settings" element={<Guard><Settings/></Guard>}/>
  </Routes>;
}
