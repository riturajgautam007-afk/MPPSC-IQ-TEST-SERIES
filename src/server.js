require("dotenv").config();
const fs=require("node:fs"),express=require("express"),helmet=require("helmet"),bcrypt=require("bcryptjs"),multer=require("multer"),XLSX=require("xlsx"),path=require("node:path"),crypto=require("node:crypto"),{createClient}=require("@supabase/supabase-js");
const db=require("./db"),{verifyTelegramInitData,issueToken,requireAuth,requireAdmin}=require("./auth");
const membership=require("./membership");
const {createQuestionBankRecovery}=require("./question-bank-recovery");
const {registerTelegramBot}=require("./telegram-bot");
const {createTranslationService}=require("./translation");
const {translateQuestion,translateMany}=createTranslationService(db);
const app=express(),port=process.env.PORT||3000,secret=process.env.JWT_SECRET;
function isTelegramAdmin(id){const ids=(process.env.ADMIN_TELEGRAM_IDS||process.env.ADMIN_TELEGRAM_ID||"").split(",").map(x=>x.trim()).filter(Boolean);return ids.includes(String(id));}
let dbReady=false,dbLastError="Database connection is not ready";
if(!secret||secret.length<32)throw new Error("JWT_SECRET must be at least 32 characters");
if(!process.env.DATABASE_URL||!process.env.SUPABASE_URL||!process.env.SUPABASE_SERVICE_ROLE_KEY)throw new Error("DATABASE_URL, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
const supabase=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false}}),bucket=process.env.SUPABASE_STORAGE_BUCKET||"mppsc-resources";
let bilingualBankCache=null,bilingualBankCacheAt=0;
async function getBilingualBank(){
 const now=Date.now();
 if(bilingualBankCache&&now-bilingualBankCacheAt<10*60*1000)return bilingualBankCache;
 const {data,error}=await supabase.storage.from(bucket).download("question-bank/bilingual-v8.json");
 if(error||!data)return {error:error||new Error("Question bank file unavailable"),questions:[]};
 const raw=await data.text();
 try{
  const questions=JSON.parse(raw);
  bilingualBankCache={questions,raw,bankVersion:String(questions[0]?._bankVersion||"")};
  bilingualBankCacheAt=now;
  return bilingualBankCache;
 }catch(error){return {error,questions:[]};}
}
const questionBankRecovery=createQuestionBankRecovery({supabase,bucket,rootDir:path.join(__dirname,"..")});
let questionBankRecoveryPromise=Promise.resolve({ok:true,restore_performed:false,restored:[],already_present:[]});
app.get("/.well-known/web-app-origin-association",(_q,s)=>s.type("application/json").send(JSON.stringify({"https://mppsc-iq-install.onrender.com":{scope:["/"]}})));
app.disable("x-powered-by");app.use(helmet({contentSecurityPolicy:false,frameguard:false}));app.use(express.json({limit:"2mb"}));const allowedOrigins=new Set(["https://mppsc-iq-quiz-miniapp.onrender.com","https://mppsc-iq-student-miniapp.onrender.com","https://mppsc-iq-install.onrender.com","https://mppsc-iq-test-series.pages.dev","https://riturajgautam007-afk.github.io"]);app.use((req,res,next)=>{const origin=req.headers.origin;if(origin&&allowedOrigins.has(origin)){res.setHeader("Access-Control-Allow-Origin",origin);res.setHeader("Vary","Origin");res.setHeader("Access-Control-Allow-Headers","Content-Type, Authorization");res.setHeader("Access-Control-Allow-Methods","GET, POST, PUT, DELETE, OPTIONS");res.setHeader("Access-Control-Allow-Credentials","true");}if(req.method==="OPTIONS")return res.sendStatus(204);next();});
const ar=fn=>(q,s,n)=>Promise.resolve(fn(q,s,n)).catch(n);
// Keep the web app online even if the database is temporarily unreachable.
app.use("/api",(q,s,n)=>{if(q.path==="/health"||q.path==="/ready")return n();if(!dbReady)return s.status(503).json({error:"Database temporarily unavailable. Please try again shortly."});n();});

const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:(Number(process.env.MAX_UPLOAD_MB)||20)*1024*1024}});
const uploadSpreadsheet=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:1,fields:10}});
const studentOnly=(q,s,n)=>(q.auth.role==="student"||q.auth.role==="admin")?n():s.status(403).json({error:"Student only"});
async function createAppNotification({title,body,unit=null,topic="",targetUrl="",eventType="update"}){await db.query("INSERT INTO app_notifications(title,body,unit,topic,target_url,event_type) VALUES($1,$2,$3,$4,$5,$6)",[String(title).slice(0,140),String(body).slice(0,500),unit?Number(unit):null,String(topic||"").slice(0,140),String(targetUrl||"").slice(0,500),eventType]);}
app.post("/api/admin/question-bank/restore-assets",requireAuth,requireAdmin,ar(async(_q,s)=>{const result=await questionBankRecovery.restoreMissing();s.json(result);}));
membership.register(app,{db,requireAuth,requireAdmin,ar});
const OIDC_ISSUER="https://oauth.telegram.org",OIDC_REDIRECT=process.env.TELEGRAM_OIDC_REDIRECT_URI||"https://mppsc-iq-telegram-platform-mdri.onrender.com/api/auth/telegram/callback";
let telegramJwksCache=null,telegramJwksAt=0;
function b64u(v){return Buffer.from(v).toString("base64url");}
function sealState(data){const key=crypto.createHash("sha256").update(secret+"|telegram-oidc-state").digest(),iv=crypto.randomBytes(12),c=crypto.createCipheriv("aes-256-gcm",key,iv);const body=Buffer.concat([c.update(JSON.stringify({...data,iat:Date.now()})),c.final()]);return b64u(Buffer.concat([iv,c.getAuthTag(),body]));}
function openState(value){const raw=Buffer.from(String(value||""),"base64url");if(raw.length<29)throw Error("Invalid login state");const key=crypto.createHash("sha256").update(secret+"|telegram-oidc-state").digest(),iv=raw.subarray(0,12),tag=raw.subarray(12,28),body=raw.subarray(28),d=crypto.createDecipheriv("aes-256-gcm",key,iv);d.setAuthTag(tag);const data=JSON.parse(Buffer.concat([d.update(body),d.final()]).toString());if(!data.iat||Date.now()-data.iat>600000||Date.now()<data.iat-60000)throw Error("Login session expired; please try again");return data;}
async function getTelegramSigningKey(kid){if(!telegramJwksCache||Date.now()-telegramJwksAt>3600000){const r=await fetch(OIDC_ISSUER+"/.well-known/jwks.json",{signal:AbortSignal.timeout(10000)});if(!r.ok)throw Error("Could not load Telegram signing keys");telegramJwksCache=await r.json();telegramJwksAt=Date.now();}const jwk=(telegramJwksCache.keys||[]).find(k=>k.kid===kid&&k.use!=="enc");if(!jwk)throw Error("Telegram signing key not found");return crypto.createPublicKey({key:jwk,format:"jwk"});}
app.get("/api/health",(_q,s)=>s.json({ok:true,app:"MPPSC IQ",version:"2.2",database:dbReady?"connected":"disconnected",databaseMessage:dbReady?undefined:dbLastError}));
app.get("/api/ready",(_q,s)=>s.status(dbReady?200:503).json({ready:dbReady,database:dbReady?"connected":"disconnected"}));
app.post("/api/translate-question",ar(async(q,s)=>{const x=q.body||{},question=String(x.question||"").trim(),options=Array.isArray(x.options)?x.options.map(v=>String(v||"").trim()):[],explanation=String(x.explanation||"").trim();if(!question||question.length>1200||options.length!==4||options.some(v=>!v||v.length>1200)||explanation.length>1200)return s.status(400).json({error:"प्रश्न, चार विकल्प और वैध व्याख्या आवश्यक हैं"});const result=await translateQuestion({question,options,explanation});if(!result)return s.status(503).json({error:"अभी अनुवाद उपलब्ध नहीं है। कृपया थोड़ी देर बाद पुनः प्रयास करें।"});s.set("Cache-Control","no-store");s.json(result);}));
app.get("/api/auth/telegram/start",(q,s)=>{s.clearCookie("mppsc_iq_logout",{secure:true,sameSite:"none",path:"/"});if(!process.env.TELEGRAM_OIDC_CLIENT_ID||!process.env.TELEGRAM_OIDC_CLIENT_SECRET)return s.status(503).send("Telegram Login अभी configure नहीं है। Render Environment में TELEGRAM_OIDC_CLIENT_SECRET जोड़ें।");const mode=q.query.mode==="admin"?"admin":"student",nonce=crypto.randomBytes(24).toString("base64url"),verifier=crypto.randomBytes(48).toString("base64url"),challenge=b64u(crypto.createHash("sha256").update(verifier).digest()),state=sealState({nonce,verifier,mode});const u=new URL(OIDC_ISSUER+"/auth");u.searchParams.set("client_id",process.env.TELEGRAM_OIDC_CLIENT_ID);u.searchParams.set("redirect_uri",OIDC_REDIRECT);u.searchParams.set("response_type","code");u.searchParams.set("scope","openid profile");u.searchParams.set("state",state);u.searchParams.set("nonce",nonce);u.searchParams.set("code_challenge",challenge);u.searchParams.set("code_challenge_method","S256");s.redirect(302,u.toString());});
app.get("/api/auth/telegram/callback",ar(async(q,s)=>{if(q.query.error)return s.redirect("/?login=cancelled");const {nonce,verifier,mode="student"}=openState(q.query.state);if(!q.query.code||!nonce||!verifier)throw Error("Telegram authorization response incomplete");const credentials=Buffer.from(process.env.TELEGRAM_OIDC_CLIENT_ID+":"+process.env.TELEGRAM_OIDC_CLIENT_SECRET).toString("base64"),form=new URLSearchParams({grant_type:"authorization_code",code:String(q.query.code),redirect_uri:OIDC_REDIRECT,client_id:process.env.TELEGRAM_OIDC_CLIENT_ID,code_verifier:verifier});const tr=await fetch(OIDC_ISSUER+"/token",{method:"POST",headers:{Authorization:"Basic "+credentials,"Content-Type":"application/x-www-form-urlencoded"},body:form,signal:AbortSignal.timeout(15000)}),tokens=await tr.json();if(!tr.ok||!tokens.id_token)throw Error("Telegram token exchange failed");const jwt=require("jsonwebtoken"),decoded=jwt.decode(tokens.id_token,{complete:true});if(!decoded||!decoded.header.kid||decoded.header.alg!=="RS256")throw Error("Unsupported Telegram ID token");const key=await getTelegramSigningKey(decoded.header.kid),claims=jwt.verify(tokens.id_token,key,{algorithms:["RS256"],issuer:OIDC_ISSUER,audience:process.env.TELEGRAM_OIDC_CLIENT_ID,clockTolerance:60});if(claims.nonce!==nonce)throw Error("Telegram login nonce mismatch");const telegramId=String(claims.id||claims.sub||"");if(!/^\d+$/.test(telegramId))throw Error("Telegram user ID missing");const adminUser=isTelegramAdmin(telegramId);if(mode==="admin"&&!adminUser)return s.redirect(302,"/?login=admin_required");const name=String(claims.name||[claims.given_name,claims.family_name].filter(Boolean).join(" ")||"Student").slice(0,160),username=String(claims.preferred_username||"").slice(0,64),r=await db.query("INSERT INTO students(telegram_id,name,username) VALUES($1,$2,$3) ON CONFLICT(telegram_id) DO UPDATE SET name=EXCLUDED.name,username=EXCLUDED.username RETURNING id",[telegramId,name,username]),token=issueToken({sub:String(r.rows[0].id),role:adminUser?"admin":"student"},secret);s.cookie("mppsc_iq_token",token,{httpOnly:true,secure:true,sameSite:"none",path:"/",maxAge:7*24*60*60*1000});s.redirect(302,"/?login=success");}));
app.post("/api/auth/telegram",ar(async(q,s)=>{try{const u=verifyTelegramInitData(q.body?.initData,process.env.TELEGRAM_BOT_TOKEN);const name=[u.first_name,u.last_name].filter(Boolean).join(" ")||"Student",r=await db.query("INSERT INTO students(telegram_id,name,username) VALUES($1,$2,$3) ON CONFLICT(telegram_id) DO UPDATE SET name=EXCLUDED.name,username=EXCLUDED.username RETURNING id,name,username",[String(u.id),name,u.username||""]),st=r.rows[0];const token=issueToken({sub:String(st.id),role:(isTelegramAdmin(u.id)?"admin":"student")},secret);s.cookie("mppsc_iq_token",token,{httpOnly:true,secure:true,sameSite:"none",path:"/",maxAge:7*24*60*60*1000});s.json({token,user:st});}catch(e){s.status(401).json({error:e.message});}}));
app.post("/api/auth/admin",(_q,s)=>s.status(403).json({error:"Admin access केवल अधिकृत Telegram ID से लॉगिन करने पर मिलेगा।"}));
app.post("/api/auth/admin/password",(q,s)=>{const configured=String(process.env.ADMIN_PASSWORD||"");if(!configured)return s.status(503).json({error:"Admin password server पर configure नहीं है।"});const ip=String(q.ip||q.socket?.remoteAddress||"unknown"),now=Date.now();global.adminPasswordAttempts=global.adminPasswordAttempts||new Map();const attempts=global.adminPasswordAttempts.get(ip)||{count:0,until:0};if(attempts.until>now&&attempts.count>=8)return s.status(429).json({error:"बहुत अधिक प्रयास हुए। 15 मिनट बाद पुनः प्रयास करें।"});const supplied=String(q.body?.password||""),a=Buffer.from(supplied),b=Buffer.from(configured),valid=a.length===b.length&&a.length>0&&crypto.timingSafeEqual(a,b);if(!valid){attempts.count=attempts.until>now?attempts.count+1:1;attempts.until=now+15*60*1000;global.adminPasswordAttempts.set(ip,attempts);return s.status(401).json({error:"Admin Password गलत है।"});}global.adminPasswordAttempts.delete(ip);const token=issueToken({sub:"admin-password",role:"admin"},secret);s.cookie("mppsc_iq_token",token,{httpOnly:true,secure:true,sameSite:"none",path:"/",maxAge:7*24*60*60*1000});s.set("Cache-Control","no-store");s.json({ok:true,token});});
app.get("/api/auth/logout",(q,s)=>{s.clearCookie("mppsc_iq_token",{httpOnly:true,secure:true,sameSite:"none",path:"/"});s.cookie("mppsc_iq_logout","1",{httpOnly:false,secure:true,sameSite:"none",path:"/",maxAge:24*60*60*1000});s.set("Cache-Control","no-store");s.redirect(302,"/");});
app.get("/api/admin/embed-token",requireAuth,requireAdmin,(q,s)=>{const token=require("jsonwebtoken").sign({sub:String(q.auth.sub),role:"admin"},secret,{expiresIn:"1h",issuer:"mppsc-iq"});s.set("Cache-Control","no-store, no-cache, must-revalidate");s.json({token,expiresIn:3600});});
app.post("/api/more-admin-check",(q,s)=>{s.set("Cache-Control","no-store");const initData=String(q.body?.initData||"").trim();if(!initData)return s.json({isAdmin:false});try{const user=verifyTelegramInitData(initData,process.env.TELEGRAM_BOT_TOKEN);return s.json({isAdmin:isTelegramAdmin(user.id)});}catch(_e){return s.json({isAdmin:false});}});
app.get("/api/me",requireAuth,ar(async(q,s)=>{if(q.auth.role==="admin")return s.json({role:"admin"});const r=await db.query("SELECT id,name,username FROM students WHERE id=$1",[+q.auth.sub]);if(!r.rows[0])return s.status(401).json({error:"Student account not found"});s.json({...r.rows[0],role:"student"});}));
app.get("/api/notifications",requireAuth,studentOnly,ar(async(q,s)=>{const sid=+q.auth.sub;const r=await db.query("SELECT n.id,n.title,n.body,n.unit,n.topic,n.target_url,n.event_type,n.created_at,(rd.notification_id IS NOT NULL) AS is_read FROM app_notifications n LEFT JOIN app_notification_reads rd ON rd.notification_id=n.id AND rd.student_id=$1 ORDER BY n.created_at DESC,n.id DESC LIMIT 50",[sid]);const unread= r.rows.filter(x=>!x.is_read).length;s.set("Cache-Control","no-store");s.json({notifications:r.rows,unread});}));
app.post("/api/notifications/:id/read",requireAuth,studentOnly,ar(async(q,s)=>{const id=Number(q.params.id);if(!Number.isInteger(id)||id<1)return s.status(400).json({error:"Notification ID गलत है"});await db.query("INSERT INTO app_notification_reads(notification_id,student_id) SELECT id,$2 FROM app_notifications WHERE id=$1 ON CONFLICT(notification_id,student_id) DO NOTHING",[id,+q.auth.sub]);s.json({ok:true});}));
app.post("/api/notifications/read-all",requireAuth,studentOnly,ar(async(q,s)=>{await db.query("INSERT INTO app_notification_reads(notification_id,student_id) SELECT n.id,$1 FROM app_notifications n ON CONFLICT(notification_id,student_id) DO NOTHING",[+q.auth.sub]);s.json({ok:true});}));
app.post("/api/admin/notifications/cleanup-technical",requireAuth,requireAdmin,ar(async(_q,s)=>{const r=await db.query("DELETE FROM app_notifications WHERE (COALESCE(title,'') ILIKE '%JSON%' OR COALESCE(body,'') ILIKE '%JSON%' OR COALESCE(title,'') ILIKE '%upload%' OR COALESCE(body,'') ILIKE '%upload%' OR COALESCE(title,'') ILIKE '%अपलोड%' OR COALESCE(body,'') ILIKE '%अपलोड%' OR COALESCE(title,'') ILIKE '%import%' OR COALESCE(body,'') ILIKE '%import%') RETURNING id");s.json({ok:true,deleted:r.rowCount});}));
app.get("/api/tests",requireAuth,ar(async(q,s)=>{const r=await db.query("SELECT t.id,t.title,t.unit,t.duration_minutes,COUNT(q.id)::int question_count FROM tests t LEFT JOIN questions q ON q.test_id=t.id "+(q.auth.role==="admin"?"":"WHERE t.published=TRUE")+" GROUP BY t.id ORDER BY t.id DESC");s.json(r.rows);}));
app.post("/api/tests",requireAuth,requireAdmin,ar(async(q,s)=>{const {title,unit="",duration_minutes=60,published=false}=q.body||{};if(!title)return s.status(400).json({error:"Test title आवश्यक"});const r=await db.query("INSERT INTO tests(title,unit,duration_minutes,published) VALUES($1,$2,$3,$4) RETURNING id",[title,unit,Math.max(1,+duration_minutes||60),!!published]);s.json({id:r.rows[0].id});}));
app.post("/api/tests/:id/publish",requireAuth,requireAdmin,ar(async(q,s)=>{const r=await db.query("UPDATE tests SET published=NOT published WHERE id=$1 RETURNING published",( [ +q.params.id ] ));if(!r.rowCount)return s.status(404).json({error:"Test नहीं मिला"});s.json({published:r.rows[0].published});}));
app.delete("/api/tests/:id",requireAuth,requireAdmin,ar(async(q,s)=>{await db.query("DELETE FROM tests WHERE id=$1",[+q.params.id]);s.json({ok:true});}));
app.post("/api/tests/:id/questions",requireAuth,requireAdmin,ar(async(q,s)=>{const x=q.body||{};if(!x.question_hi||!Array.isArray(x.options)||x.options.length!==4||x.options.some(v=>!v)||![0,1,2,3].includes(+x.correct_index))return s.status(400).json({error:"प्रश्न, चार विकल्प और सही उत्तर दें"});const en=await translateQuestion({question:x.question_hi,options:x.options,explanation:x.explanation||""});const r=await db.query("INSERT INTO questions(test_id,question_hi,question_en,options_json,options_en,correct_index,explanation,explanation_en,translation_status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id",[+q.params.id,x.question_hi,en?.question||String(x.question_en||""),JSON.stringify(x.options),JSON.stringify(en?.options||[]),+x.correct_index,x.explanation||"",en?.explanation||"",en?"done":"pending"]);const meta=(await db.query("SELECT title,unit FROM tests WHERE id=$1",[+q.params.id])).rows[0]||{};await createAppNotification({title:"नए टेस्ट प्रश्न जोड़े गए",body:(meta.title||"टेस्ट") +" में नया प्रश्न उपलब्ध है।",unit:Number(meta.unit)||null,topic:String(meta.title||""),targetUrl:"/tests.html",eventType:"new_questions"});s.json({id:r.rows[0].id,translation_status:en?"done":"pending"});}));
app.put("/api/questions/:id",requireAuth,requireAdmin,ar(async(q,s)=>{const x=q.body||{},question=String(x.question_hi||"").trim(),options=Array.isArray(x.options)?x.options.map(v=>String(v||"").trim()):[],answer=Number(x.correct_index),id=Number(q.params.id);if(!Number.isInteger(id)||id<1||!question||options.length!==4||options.some(v=>!v)||!Number.isInteger(answer)||answer<0||answer>3)return s.status(400).json({error:"प्रश्न, चार भरे हुए विकल्प और सही उत्तर (A-D) आवश्यक हैं"});let en=null;try{en=await translateQuestion({question,options,explanation:String(x.explanation||"")});}catch(translationError){console.warn("Question saved; English translation pending:",translationError.message);}const r=await db.query("UPDATE questions SET question_hi=$1,question_en=$2,options_json=$3,options_en=$4,correct_index=$5,explanation=$6,explanation_en=$7,translation_status=$8 WHERE id=$9 RETURNING id",[question,en?.question||String(x.question_en||""),JSON.stringify(options),JSON.stringify(en?.options||[]),answer,String(x.explanation||""),en?.explanation||"",en?"done":"pending",id]);if(!r.rowCount)return s.status(404).json({error:"प्रश्न नहीं मिला"});const meta=(await db.query("SELECT t.title,t.unit FROM tests t JOIN questions q ON q.test_id=t.id WHERE q.id=$1",[id])).rows[0]||{};await createAppNotification({title:"टेस्ट प्रश्न में त्रुटि सुधार",body:(meta.title||"टेस्ट") +" के एक प्रश्न में सुधार किया गया है।",unit:Number(meta.unit)||null,topic:String(meta.title||""),targetUrl:"/tests.html",eventType:"correction"});s.json({ok:true,translation_status:en?"done":"pending"});}));
app.delete("/api/questions/:id",requireAuth,requireAdmin,ar(async(q,s)=>{const id=Number(q.params.id);if(!Number.isInteger(id)||id<1)return s.status(400).json({error:"प्रश्न ID गलत है"});const c=await db.pool.connect();try{await c.query("BEGIN");const exists=await c.query("SELECT id,test_id FROM questions WHERE id=$1 FOR UPDATE",[id]);if(!exists.rowCount){await c.query("ROLLBACK");return s.status(404).json({error:"प्रश्न नहीं मिला"});}const testId=exists.rows[0].test_id;await c.query("DELETE FROM wrong_questions WHERE question_id=$1",[id]);const r=await c.query("DELETE FROM questions WHERE id=$1 RETURNING id",[id]);await c.query("WITH ranked AS (SELECT id,ROW_NUMBER() OVER (ORDER BY sort_order,id)::int AS new_order FROM questions WHERE test_id=$1) UPDATE questions q SET sort_order=ranked.new_order FROM ranked WHERE q.id=ranked.id",[testId]);await c.query("COMMIT");s.json({ok:true,deleted_id:r.rows[0].id,order_resequenced:true});}catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}}));
app.get("/api/tests/:id/questions",requireAuth,ar(async(q,s)=>{const t=(await db.query("SELECT * FROM tests WHERE id=$1",[+q.params.id])).rows[0];if(!t||(!t.published&&q.auth.role!=="admin"))return s.status(404).json({error:"Test नहीं मिला"});const rows=(await db.query("SELECT id,question_hi,question_en,options_json,options_en,correct_index,explanation,explanation_en,translation_status FROM questions WHERE test_id=$1 ORDER BY sort_order,id",[t.id])).rows;s.json({test:{id:t.id,title:t.title,unit:t.unit,duration_minutes:t.duration_minutes},questions:rows.map(x=>{const parseOptions=v=>{if(typeof v==="string"){try{v=JSON.parse(v)}catch{return []}}if(Array.isArray(v))return v.map(z=>String(z??"").trim());if(v&&typeof v==="object")return ["A","B","C","D"].map((k,i)=>String(v[k]??v[k.toLowerCase()]??v["option_"+k.toLowerCase()]??v["option"+(i+1)]??"").trim());return []};const primary=parseOptions(x.options_json),english=parseOptions(x.options_en),options=primary.length===4&&primary.every(Boolean)?primary:(english.length===4&&english.every(Boolean)?english:primary);return {id:x.id,question_hi:x.question_hi,question_en:x.question_en,options,options_en:english,explanation_en:x.explanation_en,translation_status:x.translation_status,...(q.auth.role==="admin"?{correct_index:x.correct_index,explanation:x.explanation}:{})}})});}));
app.post("/api/tests/:id/submit",requireAuth,studentOnly,ar(async(q,s)=>{const t=(await db.query("SELECT * FROM tests WHERE id=$1 AND published=TRUE",[+q.params.id])).rows[0];if(!t)return s.status(404).json({error:"Test उपलब्ध नहीं"});const qs=(await db.query("SELECT id,correct_index,explanation FROM questions WHERE test_id=$1 ORDER BY sort_order,id",[t.id])).rows,raw=q.body?.answers&&typeof q.body.answers==="object"&&!Array.isArray(q.body.answers)?q.body.answers:{},validIds=new Set(qs.map(x=>String(x.id))),ans={};for(const [id,value] of Object.entries(raw)){const n=Number(value);if(validIds.has(String(id))&&Number.isInteger(n)&&n>=0&&n<=3)ans[id]=n;}const rawMarks=Array.isArray(q.body?.review_marks)?q.body.review_marks:[],marks=[...new Set(rawMarks.map(Number).filter(id=>validIds.has(String(id))))];const sid=+q.auth.sub;let score=0;const c=await db.pool.connect();try{await c.query("BEGIN");for(const x of qs){if(ans[x.id]===x.correct_index){score++;await c.query("DELETE FROM wrong_questions WHERE student_id=$1 AND question_id=$2",[sid,x.id]);}else await c.query("INSERT INTO wrong_questions(student_id,test_id,question_id,last_answer) VALUES($1,$2,$3,$4) ON CONFLICT(student_id,question_id) DO UPDATE SET last_answer=EXCLUDED.last_answer",[sid,t.id,x.id,ans[x.id]??null]);}await c.query("INSERT INTO attempts(student_id,test_id,score,total,answers_json,review_marks_json) VALUES($1,$2,$3,$4,$5,$6)",[sid,t.id,score,qs.length,JSON.stringify(ans),JSON.stringify(marks)]);await c.query("COMMIT");}catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}s.json({score,total:qs.length,percentage:qs.length?Math.round(score/qs.length*100):0,review:qs.map(x=>({id:x.id,correct_index:x.correct_index,explanation:x.explanation||""}))});}));
app.get("/api/wrong-questions",requireAuth,studentOnly,ar(async(q,s)=>{const r=await db.query("SELECT w.id wrong_id,q.id,q.question_hi,q.question_en,q.options_json,q.correct_index,q.explanation,t.title test_title FROM wrong_questions w JOIN questions q ON q.id=w.question_id JOIN tests t ON t.id=w.test_id WHERE w.student_id=$1 ORDER BY w.id DESC",[+q.auth.sub]);s.json(r.rows.map(x=>({...x,options:x.options_json})));}));
app.post("/api/wrong-questions/:id/resolve",requireAuth,studentOnly,ar(async(q,s)=>{const x=(await db.query("SELECT w.id,q.correct_index FROM wrong_questions w JOIN questions q ON q.id=w.question_id WHERE w.id=$1 AND w.student_id=$2",[+q.params.id,+q.auth.sub])).rows[0];if(!x)return s.status(404).json({error:"प्रश्न नहीं मिला"});if(+q.body.answer!==x.correct_index){const detail=(await db.query("SELECT explanation,options_json FROM questions WHERE id=(SELECT question_id FROM wrong_questions WHERE id=$1)",[x.id])).rows[0]||{};return s.json({correct:false,correct_index:x.correct_index,explanation:detail.explanation||"",options:detail.options_json||[]});}await db.query("DELETE FROM wrong_questions WHERE id=$1",[x.id]);s.json({correct:true});}));
app.get("/api/attempts/mine",requireAuth,studentOnly,ar(async(q,s)=>{const r=await db.query("SELECT a.id,a.score,a.total,a.created_at,a.review_marks_json,t.title,t.unit FROM attempts a JOIN tests t ON t.id=a.test_id WHERE a.student_id=$1 ORDER BY a.id DESC",[+q.auth.sub]);s.json(r.rows);}));
app.get("/api/attempts/:id/review",requireAuth,studentOnly,ar(async(q,s)=>{const attempt=(await db.query("SELECT a.id,a.test_id,a.score,a.total,a.answers_json,a.review_marks_json,a.created_at,t.title,t.unit FROM attempts a JOIN tests t ON t.id=a.test_id WHERE a.id=$1 AND a.student_id=$2",[+q.params.id,+q.auth.sub])).rows[0];if(!attempt)return s.status(404).json({error:"यह टेस्ट रिकॉर्ड नहीं मिला"});let answers=attempt.answers_json||{};if(typeof answers==="string"){try{answers=JSON.parse(answers)}catch{answers={}}}const rows=(await db.query("SELECT id,question_hi,question_en,options_json,correct_index,explanation FROM questions WHERE test_id=$1 ORDER BY sort_order,id",[attempt.test_id])).rows;s.json({...attempt,review_marks_json:attempt.review_marks_json||[],questions:rows.map(x=>({id:x.id,question_hi:x.question_hi,question_en:x.question_en,options:Array.isArray(x.options_json)?x.options_json:(typeof x.options_json==="string"?JSON.parse(x.options_json):[]),selected_index:answers[String(x.id)]??null,correct_index:x.correct_index,explanation:x.explanation||""}))});}));
app.get("/api/bilingual-question-bank",ar(async(_q,s)=>{const bank=await getBilingualBank();if(bank.error)return s.json({ok:false,questions:[]});s.set("Cache-Control","public, max-age=300, stale-while-revalidate=600");s.json({ok:true,bankVersion:bank.bankVersion,questions:bank.questions});}));
app.post("/api/admin/question-bank/import-bilingual",requireAuth,requireAdmin,upload.single("file"),ar(async(q,s)=>{if(!q.file)return s.status(400).json({error:"Bilingual JSON file चुनें"});let rows;try{rows=JSON.parse(q.file.buffer.toString("utf8"));}catch(_){return s.status(400).json({error:"JSON फ़ाइल पढ़ी नहीं जा सकी"});}if(!Array.isArray(rows)||!rows.length||rows.length>50000)return s.status(400).json({error:"फ़ाइल में प्रश्नों की सूची सही नहीं है"});const questions=[],counts={};for(let i=0;i<rows.length;i++){const x=rows[i]||{},match=String(x.unit||"").match(/\d+/),unit=match?Number(match[0]):0;if(unit===4)continue;if(![1,2,3,5,6,7,8,9,10].includes(unit))return s.status(400).json({error:"पंक्ति "+(i+1)+" में Unit सही नहीं है"});const qhi=String(x["प्रश्न (हिंदी)"]||"").trim(),en=String(x["Question (English)"]||"").trim(),options="ABCD".split("").map(c=>String(x["विकल्प "+c+" (हिंदी)"]||"").trim()),options_en="ABCD".split("").map(c=>String(x["Option "+c+" (English)"]||"").trim()),rawAnswer=String(x["सही उत्तर"]||"").trim().toUpperCase(),answer=rawAnswer.length===1&&"ABCD".includes(rawAnswer)?"ABCD".indexOf(rawAnswer):/^\d$/.test(rawAnswer)?Number(rawAnswer):-1;if(!qhi||!en||options.some(v=>!v)||options_en.some(v=>!v)||answer<0||answer>3)return s.status(400).json({error:"पंक्ति "+(i+1)+" में हिंदी/English प्रश्न, चारों विकल्प या सही उत्तर अधूरा है"});questions.push({unit,q:qhi,en,options,options_en,answer,explanation:String(x["व्याख्या (हिंदी)"]||"").trim(),explanation_en:String(x["Explanation (English)"]||"").trim(),translation_status:"done",_bankVersion:"bilingual-v8"});counts[unit]=(counts[unit]||0)+1;}const required=[1,2,3,5,6,7,8,9,10];if(required.some(u=>!counts[u]))return s.status(400).json({error:"फ़ाइल में सभी आवश्यक Units 01–03 और 05–10 के प्रश्न होने चाहिए"});const bankVersion=crypto.createHash("sha256").update(JSON.stringify(questions)).digest("hex").slice(0,20);for(const item of questions)item._bankVersion=bankVersion;const payload=Buffer.from(JSON.stringify(questions));const {error}=await supabase.storage.from(bucket).upload("question-bank/bilingual-v8.json",payload,{upsert:true,contentType:"application/json",cacheControl:"300"});if(error)throw error;bilingualBankCache={questions,raw:payload.toString("utf8"),bankVersion};bilingualBankCacheAt=Date.now();s.json({ok:true,total:questions.length,counts,unit4:"unchanged",bytes:payload.length,bankVersion});}));
app.get("/api/question-bank-overrides",ar(async(_q,s)=>{const [r,a,bankFile]=await Promise.all([db.query("SELECT unit,question_index,question_json FROM question_bank_edits"),db.query("SELECT unit,question_json FROM question_bank_additions ORDER BY id"),getBilingualBank()]);let currentBankVersion="",currentQuestions=[],grouped=Array.from({length:11},()=>[]);if(!bankFile.error&&Array.isArray(bankFile.questions)){currentQuestions=bankFile.questions;currentBankVersion=bankFile.bankVersion;for(const item of currentQuestions){const unit=Number(item.unit);if(Number.isInteger(unit)&&unit>=1&&unit<=10)grouped[unit].push(item);}}const edits={},additions={};const hasHindi=value=>/[\u0900-\u097F]/.test(String(value||""));for(const x of r.rows){const u=Number(x.unit),idx=Number(x.question_index),version=String(x.question_json?._bankVersion||"");const source=grouped[u]?.[idx],sourceVersion=String(source?._bankVersion||currentBankVersion||"");if(u===4||!version||!sourceVersion||version===sourceVersion){const item={...x.question_json};if(source&&hasHindi(source.q)&&String(item.q||"").trim()&&!hasHindi(item.q)){const englishQuestion=String(item.q||"");if(!String(item.en||"").trim()||String(item.en).trim()===String(source.en||"").trim())item.en=englishQuestion;item.q=source.q;if(Array.isArray(source.options)&&source.options.length===4&&Array.isArray(item.options)&&item.options.length===4&&item.options.every(v=>!hasHindi(v))&&source.options.some(hasHindi)){if(!Array.isArray(item.options_en)||item.options_en.length!==4||item.options_en.every(v=>!String(v||"").trim()))item.options_en=item.options;item.options=source.options;}if(String(item.explanation||"").trim()&&!hasHindi(item.explanation)&&hasHindi(source.explanation||"")){if(!String(item.explanation_en||"").trim())item.explanation_en=item.explanation;item.explanation=source.explanation;}}edits[String(x.unit)+":"+String(x.question_index)]=item;}}for(const x of a.rows){(additions[String(x.unit)]??=[]).push(x.question_json);}s.json({edits,additions,currentBankVersion});}));
app.post("/api/admin/question-bank/:unit/import-json",requireAuth,requireAdmin,upload.single("file"),ar(async(q,s)=>{
 const unit=Number(q.params.unit),file=q.file;
 if(!Number.isInteger(unit)||unit<1||unit>10)return s.status(400).json({error:"Unit 1 से 10 चुनें"});
 if(!file)return s.status(400).json({error:"JSON फ़ाइल चुनें"});
 let input;try{input=JSON.parse(file.buffer.toString("utf8"));}catch(_){return s.status(400).json({error:"JSON फ़ाइल पढ़ी नहीं जा सकी"});}
 if(!Array.isArray(input)||!input.length||input.length>50000)return s.status(400).json({error:"JSON में प्रश्नों या टॉपिक की सूची सही नहीं है"});
 const splitBilingual=value=>{
  const lines=String(value??"").replace(/\n/g,"<br>").replace(/\r?\n/g,"<br>").split(/<br\s*\/?\s*>/i),hi=[],en=[];
  for(const line of lines){const clean=String(line||"").trim();if(!clean)continue;const segments=clean.split(/\s*\|\s*/).map(v=>v.trim()).filter(Boolean);
   for(const segment of segments){const slash=segment.match(/\s+\/\s+/);if(!slash){hi.push(segment);en.push(segment);continue;}const at=slash.index;hi.push(segment.slice(0,at).trim());en.push(segment.slice(at+slash[0].length).trim()||segment.slice(0,at).trim());}
  }return {hi:hi.join("<br>"),en:en.join("<br>")};
 };
 const groups=input.every(x=>Array.isArray(x?.questions))?input:[{title:"JSON Import",questions:input}],clean=[];
 const total=groups.reduce((n,g)=>n+(Array.isArray(g?.questions)?g.questions.length:0),0);
 if(!total||total>50000)return s.status(400).json({error:"JSON में प्रश्नों की कुल संख्या सही नहीं है"});
 for(let gi=0;gi<groups.length;gi++){
  const group=groups[gi]||{},topic=String(group.title||group.topic||"सामान्य प्रश्न").split(/\s+\/\s+/)[0].replace(/^\s*\d+\.\s*/,"").trim().slice(0,120)||"सामान्य प्रश्न";
  for(let i=0;i<group.questions.length;i++){
   const x=group.questions[i]||{},pair=splitBilingual(x.q??x.question_hi??x.question??""),rawOpts=Array.isArray(x.opts)?x.opts:x.options,opts=Array.isArray(rawOpts)?rawOpts.map(splitBilingual):[];
   const rawAnswer=x.ans??x.correct_index??x.answer,letter=String(x.ans_letter??rawAnswer??"").trim().toUpperCase();
   const answer=Number.isInteger(Number(rawAnswer))?Number(rawAnswer):("ABCD".includes(letter)&&letter.length===1?"ABCD".indexOf(letter):-1);
   if(!pair.hi||opts.length!==4||opts.some(o=>!o.hi)||!Number.isInteger(answer)||answer<0||answer>3)return s.status(400).json({error:topic+" · प्रश्न "+(i+1)+" में प्रश्न, चार विकल्प या सही उत्तर सही नहीं है"});
   clean.push({q:pair.hi,en:pair.en,options:opts.map(o=>o.hi),options_en:opts.map(o=>o.en),answer,explanation:String(x.explanation??"").trim(),explanation_en:String(x.explanation_en??"").trim(),topic,source_num:x.num??null,tag:String(x.tag||"")});
  }
 }
 const norm=v=>String(v||"").normalize("NFKC").toLocaleLowerCase("hi").replace(/[\s\p{P}]+/gu," ").trim();
 const existing=(await db.query("SELECT question_json FROM question_bank_additions WHERE unit=$1",[unit])).rows.map(x=>norm(x.question_json?.q));
 const seen=new Set(existing),fresh=[];let skipped=0;
 for(const item of clean){const key=norm(item.q);if(!key||seen.has(key)){skipped++;continue;}seen.add(key);fresh.push(item);}
 const client=await db.pool.connect();
 try{await client.query("BEGIN");for(let offset=0;offset<fresh.length;offset+=500){const batch=fresh.slice(offset,offset+500);await client.query("INSERT INTO question_bank_additions(unit,question_json) SELECT $1,source.question_json FROM jsonb_to_recordset($2::jsonb) AS source(question_json jsonb)",[unit,JSON.stringify(batch.map(question_json=>({question_json})))]);}await client.query("COMMIT");}
 catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
 s.json({ok:true,unit,total:clean.length,imported:fresh.length,skipped,topics:groups.length});
}));
app.post("/api/admin/question-bank/:unit/append",requireAuth,requireAdmin,ar(async(q,s)=>{const unit=Number(q.params.unit),items=q.body?.questions;if(!Number.isInteger(unit)||unit<1||unit>10)return s.status(400).json({error:"Unit 1 से 10 चुनें"});if(!Array.isArray(items)||!items.length||items.length>1000)return s.status(400).json({error:"कम से कम एक और अधिकतम 1000 प्रश्न भेजें"});const clean=[];for(let i=0;i<items.length;i++){const x=items[i]||{};let questionHi=String(x.question_hi||"").trim(),questionEn=String(x.question_en||"").trim(),opts=Array.isArray(x.options)?x.options.map(v=>String(v||"").trim()):[],optsEn=Array.isArray(x.options_en)?x.options_en.map(v=>String(v||"").trim()):[];const hasHindi=v=>/[\u0900-\u097F]/.test(String(v||""));if(!hasHindi(questionHi)&&hasHindi(questionEn))[questionHi,questionEn]=[questionEn,questionHi];if(opts.length===4&&optsEn.length===4&&opts.every(v=>!hasHindi(v))&&optsEn.some(hasHindi))[opts,optsEn]=[optsEn,opts];if(!hasHindi(questionHi)||opts.length!==4||opts.some(v=>!v)||!Number.isInteger(Number(x.correct_index))||Number(x.correct_index)<0||Number(x.correct_index)>3)return s.status(400).json({error:"प्रश्न "+(i+1)+" में हिंदी प्रश्न, चार विकल्प और सही उत्तर जाँचें। English/Hindi कॉलम का क्रम भी जाँचें।"});clean.push({q:questionHi,en:questionEn,options:opts,options_en:optsEn,answer:Number(x.correct_index),explanation:String(x.explanation||""),explanation_en:String(x.explanation_en||"").trim(),topic:"",_bankVersion:"bilingual-v8"});}const norm=v=>String(v||"").normalize("NFKC").toLocaleLowerCase("hi").replace(/[\\s\\p{P}]+/gu," ").trim();const missing=clean.map((x,i)=>({x,i})).filter(({x})=>!x.en||x.options_en.length!==4||x.options_en.some(v=>!v)||(!x.explanation_en&&x.explanation));const translations=await translateMany(missing.map(({x})=>({q:x.q,options:x.options,explanation:x.explanation})));for(let j=0;j<missing.length;j++){const {x,i}=missing[j],tr=translations[j];if(tr){if(!x.en)x.en=tr.question;if(x.options_en.length!==4||x.options_en.some(v=>!v))x.options_en=tr.options;if(!x.explanation_en)x.explanation_en=tr.explanation;}}for(const item of clean)item.translation_status=item.en&&item.options_en.length===4&&item.options_en.every(Boolean)?"done":"pending";const existing=(await db.query("SELECT question_json FROM question_bank_additions WHERE unit=$1",[unit])).rows.map(x=>norm(x.question_json?.q));const seen=new Set(existing),fresh=[],duplicates=[];for(let i=0;i<clean.length;i++){const key=norm(clean[i].q);if(seen.has(key)){duplicates.push(i+1);continue;}seen.add(key);fresh.push(clean[i]);}const c=await db.pool.connect();try{await c.query("BEGIN");for(const item of fresh)await c.query("INSERT INTO question_bank_additions(unit,question_json) VALUES($1,$2)",[unit,JSON.stringify(item)]);await c.query("COMMIT");s.json({ok:true,unit,imported:fresh.length,skipped:duplicates.length,duplicateRows:duplicates,duplicateDetails:duplicates.map(row=>({row,question:clean[row-1]?.q||"",reason:"यह प्रश्न इस यूनिट के प्रश्न बैंक में पहले से मौजूद है"}))});}catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}}));

app.get("/api/admin/more-question-bank/all",requireAuth,requireAdmin,ar(async(_q,s)=>{
 const r=await db.query("SELECT id,unit,question_json,created_at FROM more_question_bank_additions ORDER BY unit,id");
 s.json({unit:"all",questions:r.rows.map(x=>({...x.question_json,id:x.id,unit:Number(x.unit),created_at:x.created_at}))});
}));
app.get("/api/admin/more-question-bank/:unit",requireAuth,requireAdmin,ar(async(q,s)=>{const unit=Number(q.params.unit);if(!Number.isInteger(unit)||unit<1||unit>10)return s.status(400).json({error:"Unit 1 से 10 चुनें"});const r=await db.query("SELECT id,question_json,created_at FROM more_question_bank_additions WHERE unit=$1 ORDER BY id",[unit]);s.json({unit,questions:r.rows.map(x=>({...x.question_json,id:x.id,created_at:x.created_at}))});}));
app.post("/api/admin/more-question-bank/:unit/delete-latest-upload",requireAuth,requireAdmin,ar(async(q,s)=>{
 const unit=Number(q.params.unit);
 if(!Number.isInteger(unit)||unit<1||unit>10)return s.status(400).json({error:"More Unit 1 से 10 चुनें"});
 const r=await db.query("WITH latest AS (SELECT MAX(created_at) AS batch_time FROM more_question_bank_additions WHERE unit=$1) DELETE FROM more_question_bank_additions WHERE unit=$1 AND created_at=(SELECT batch_time FROM latest) RETURNING id",[unit]);
 s.json({ok:true,unit,deleted:r.rowCount});
}));
app.put("/api/admin/more-question-bank/additions/:id",requireAuth,requireAdmin,ar(async(q,s)=>{
 const id=Number(q.params.id),x=q.body||{};
 if(!Number.isInteger(id)||id<1)return s.status(400).json({error:"प्रश्न ID सही नहीं है"});
 const question=String(x.q||"").trim(),en=String(x.en||"").trim();
 const options=Array.isArray(x.options)?x.options.map(v=>String(v||"").trim()):[];
 const optionsEn=Array.isArray(x.options_en)?x.options_en.map(v=>String(v||"").trim()):[];
 const answer=Number(x.answer);
 if(!question||!en||options.length!==4||options.some(v=>!v)||optionsEn.length!==4||optionsEn.some(v=>!v)||!Number.isInteger(answer)||answer<0||answer>3)return s.status(400).json({error:"हिंदी/English प्रश्न, दोनों भाषाओं के चार विकल्प और सही उत्तर आवश्यक हैं"});
 const value={q:question,en,options,options_en:optionsEn,answer,explanation:String(x.explanation||""),explanation_en:String(x.explanation_en||""),topic:String(x.topic||"").trim()};
 const r=await db.query("UPDATE more_question_bank_additions SET question_json=$1 WHERE id=$2 RETURNING id,unit,question_json",[JSON.stringify(value),id]);
 if(!r.rowCount)return s.status(404).json({error:"प्रश्न नहीं मिला"});
 const unit=Number(r.rows[0].unit),topic=String(value.topic||"").trim();
 await createAppNotification({title:"More · Unit "+unit+" · प्रश्न सुधार",body:"प्रश्न और/या विकल्प अपडेट किए गए हैं। संशोधित प्रश्न का अभ्यास करें।",unit,topic,targetUrl:"/more-revision-quiz.html?unit="+unit+(topic?"&topic="+encodeURIComponent(topic):""),eventType:"correction"});
 s.json({ok:true,id,unit,saved:true});
}));
app.post("/api/admin/more-question-bank/additions/bulk-delete",requireAuth,requireAdmin,ar(async(q,s)=>{
 const raw=q.body?.ids;
 if(!Array.isArray(raw)||!raw.length||raw.length>5000)return s.status(400).json({error:"हटाने के लिए प्रश्न चुनें"});
 const ids=[...new Set(raw.map(Number).filter(x=>Number.isInteger(x)&&x>0))];
 if(!ids.length||ids.length!==raw.length)return s.status(400).json({error:"चयनित प्रश्न ID सही नहीं हैं"});
 const r=await db.query("DELETE FROM more_question_bank_additions WHERE id=ANY($1::int[]) RETURNING id,unit",[ids]);
 s.json({ok:true,deleted:r.rowCount,units:[...new Set(r.rows.map(x=>Number(x.unit)))]});
}));
app.delete("/api/admin/more-question-bank/additions/:id",requireAuth,requireAdmin,ar(async(q,s)=>{const id=Number(q.params.id);if(!Number.isInteger(id)||id<1)return s.status(400).json({error:"प्रश्न ID सही नहीं है"});const r=await db.query("DELETE FROM more_question_bank_additions WHERE id=$1 RETURNING id,unit",[id]);if(!r.rowCount)return s.status(404).json({error:"प्रश्न नहीं मिला"});s.json({ok:true,id,unit:r.rows[0].unit});}));
app.get("/api/more-question-bank/:unit/topics",ar(async(q,s)=>{const unit=Number(q.params.unit);if(!Number.isInteger(unit)||unit<1||unit>10)return s.status(400).json({error:"Unit 1 से 10 चुनें"});const r=await db.query("SELECT question_json FROM more_question_bank_additions WHERE unit=$1 ORDER BY id",[unit]);const map=new Map();for(const row of r.rows){const topic=String(row.question_json?.topic||(unit===2?"प्रागैतिहासिक काल":"सामान्य प्रश्न")).trim()||(unit===2?"प्रागैतिहासिक काल":"सामान्य प्रश्न");map.set(topic,(map.get(topic)||0)+1);}s.json({unit,topics:[...map.entries()].map(([name,count])=>({name,count}))});}));
app.get("/api/more-question-bank/:unit/topic/:topic",ar(async(q,s)=>{const unit=Number(q.params.unit),topic=String(q.params.topic||"").trim();if(!Number.isInteger(unit)||unit<1||unit>10||!topic)return s.status(400).json({error:"Unit या Topic सही नहीं है"});const r=await db.query("SELECT id,question_json FROM more_question_bank_additions WHERE unit=$1 ORDER BY id",[unit]);const questions=r.rows.filter(x=>(String(x.question_json?.topic||(unit===2?"प्रागैतिहासिक काल":"सामान्य प्रश्न")).trim()||(unit===2?"प्रागैतिहासिक काल":"सामान्य प्रश्न"))===topic).map(x=>({...x.question_json,id:x.id}));s.json({unit,topic,questions});}));
app.get("/api/more-question-bank/:unit",ar(async(q,s)=>{const unit=Number(q.params.unit);if(!Number.isInteger(unit)||unit<1||unit>10)return s.status(400).json({error:"Unit 1 से 10 चुनें"});const r=await db.query("SELECT id,question_json FROM more_question_bank_additions WHERE unit=$1 ORDER BY id",[unit]);s.json({unit,questions:r.rows.map(x=>({...x.question_json,id:x.id}))});}));
app.get("/api/more-question-bank-counts",ar(async(_q,s)=>{const r=await db.query("SELECT unit,COUNT(*)::int AS count FROM more_question_bank_additions GROUP BY unit ORDER BY unit");const counts=Array(10).fill(0);for(const x of r.rows)counts[Number(x.unit)-1]=Number(x.count);s.json({counts});}));
app.post("/api/admin/more-question-bank/:unit/import-json",requireAuth,requireAdmin,upload.single("file"),ar(async(q,s)=>{
 const unit=Number(q.params.unit),file=q.file;
 if(!Number.isInteger(unit)||unit<1||unit>10)return s.status(400).json({error:"More Unit 1 से 10 चुनें"});
 if(!file)return s.status(400).json({error:"JSON फ़ाइल चुनें"});
 let groups;try{groups=JSON.parse(file.buffer.toString("utf8"));}catch(_){return s.status(400).json({error:"JSON फ़ाइल पढ़ी नहीं जा सकी"});}
 if(!Array.isArray(groups)||!groups.length||groups.length>100)return s.status(400).json({error:"JSON में टॉपिक की सूची सही नहीं है"});
 const splitBilingual=value=>{
  // Keep all Hindi/English fragments. Slash pairs are language separators, not row truncation points.
  const source=String(value??"").replace(/\\n/g,"<br>").replace(/\r?\n/g,"<br>").replace(/<br\s*\/?\s*>/gi,"<br>").replace(/\s*\|\s*/g,"<br>");
  const rows=source.split("<br>").flatMap(line=>line.split(/(?=\s*[1-9]\d*\.\s*(?=[\u0900-\u097F]))/)).map(x=>x.trim()).filter(Boolean);
  const strip=(line,language)=>{
   const out=language==="hi"
    ?line.replace(/[A-Za-z][A-Za-z0-9’'.-]*/g," ")
    :line.replace(/[\u0900-\u097F]+/g," ");
   return out.replace(/\s*\/\s*/g," — ").replace(/\s+/g," ").replace(/\s+([,;:])/g,"$1").trim();
  };
  const hi=rows.map(line=>strip(line,"hi")).filter(line=>/[\u0900-\u097F]/.test(line)).join("<br>");
  const en=rows.map(line=>strip(line,"en")).filter(line=>/[A-Za-z]/.test(line)).join("<br>");
  return {hi:hi||source,en:en||source};
 };
 const cleanGroups=[],totalInput=groups.reduce((n,g)=>n+(Array.isArray(g?.questions)?g.questions.length:0),0);
 if(totalInput<1||totalInput>50000)return s.status(400).json({error:"प्रश्नों की कुल संख्या सही नहीं है"});
 for(let ti=0;ti<groups.length;ti++){
  const g=groups[ti]||{},topic=String(g.title||"").split(/\s+\/\s+/)[0].replace(/^\s*\d+\.\s*/,"").trim().slice(0,120),items=g.questions;
  if(!topic||!Array.isArray(items)||!items.length)return s.status(400).json({error:"टॉपिक "+(ti+1)+" का नाम या प्रश्न सूची सही नहीं है"});
  const questions=[];
  for(let qi=0;qi<items.length;qi++){const x=items[qi]||{},pair=splitBilingual(x.q),opts=Array.isArray(x.opts)?x.opts.map(splitBilingual):[],answer=Number(x.ans);
   if(!pair.hi||opts.length!==4||opts.some(o=>!o.hi)||!Number.isInteger(answer)||answer<0||answer>3)return s.status(400).json({error:topic+" · प्रश्न "+(qi+1)+" में प्रश्न, चार विकल्प या सही उत्तर सही नहीं है"});
   questions.push({q:pair.hi,en:pair.en,options:opts.map(o=>o.hi),options_en:opts.map(o=>o.en),answer,explanation:"",explanation_en:"",topic,source_num:x.num??null,tag:String(x.tag||"")});
  }
  cleanGroups.push({topic,questions});
 }
 const existingRows=(await db.query("SELECT id,question_json FROM more_question_bank_additions WHERE unit=$1 ORDER BY id",[unit])).rows;
 const norm=v=>String(v||"").normalize("NFKC").toLocaleLowerCase("hi").replace(/[\\s\\p{P}]+/gu," ").trim();
 const existingByQ=new Map();for(const row of existingRows){const key=norm(row.question_json?.q);if(key&&!existingByQ.has(key))existingByQ.set(key,row);}
 const seen=new Set(),allItems=[],counts=[];
 for(const group of cleanGroups){let updated=0,skipped=0;for(const item of group.questions){const key=norm(item.q);if(seen.has(key)){skipped++;continue;}seen.add(key);const old=existingByQ.get(key);allItems.push({...item,_updateId:old?.id||null});if(old)updated++;}
  counts.push({topic:group.topic,total:group.questions.length,imported:group.questions.length-updated-skipped,updated,skipped});
 }
 const client=await db.pool.connect();let imported=0,updated=0;
 try{
  await client.query("BEGIN");
  const updates=allItems.filter(x=>x._updateId).map(x=>({id:x._updateId,question_json:(({ _updateId,...clean })=>clean)(x)}));
  const inserts=allItems.filter(x=>!x._updateId).map(x=>(({ _updateId,...clean })=>clean)(x));
  for(let offset=0;offset<updates.length;offset+=500){
   const batch=updates.slice(offset,offset+500);
   await client.query("UPDATE more_question_bank_additions AS target SET question_json=source.question_json FROM jsonb_to_recordset($1::jsonb) AS source(id integer,question_json jsonb) WHERE target.id=source.id",[JSON.stringify(batch)]);
  }
  for(let offset=0;offset<inserts.length;offset+=500){
   const batch=inserts.slice(offset,offset+500);
   await client.query("INSERT INTO more_question_bank_additions(unit,question_json) SELECT $1,source.question_json FROM jsonb_to_recordset($2::jsonb) AS source(question_json jsonb)",[unit,JSON.stringify(batch.map(question_json=>({question_json})))]);
  }
  await client.query("COMMIT");updated=updates.length;imported=inserts.length;
 }catch(e){await client.query("ROLLBACK");throw e;}finally{client.release();}
 const notices=counts.filter(x=>x.imported||x.updated).map(x=>({topic:x.topic,total_count:x.imported+x.updated}));
 if(notices.length)await db.query(`INSERT INTO app_notifications(title,body,unit,topic,target_url,event_type) SELECT 'More · Unit '||$2::text||' · '||n.topic,(n.total_count::text||' नए प्रश्न अभ्यास के लिए उपलब्ध हैं। अभी अभ्यास शुरू करें।'),$2::integer,n.topic,'/more-revision-quiz.html?unit='||$2::text||'&topic='||replace(replace(replace(n.topic,' ','%20'),'&','%26'),'/','%2F'),'new_questions' FROM jsonb_to_recordset($1::jsonb) AS n(topic text,total_count integer)`,[JSON.stringify(notices),unit]);
 s.json({ok:true,unit,topics:counts.length,total:totalInput,imported,updated,skipped:counts.reduce((n,x)=>n+x.skipped,0),counts});
}));
app.post("/api/admin/more-question-bank/:unit/append",requireAuth,requireAdmin,ar(async(q,s)=>{const unit=Number(q.params.unit),items=q.body?.questions;if(!Number.isInteger(unit)||unit<1||unit>10)return s.status(400).json({error:"More Unit 1 से 10 चुनें"});if(!Array.isArray(items)||!items.length||items.length>1000)return s.status(400).json({error:"More अपलोड जाँच: questions "+(Array.isArray(items)?"मिले ("+items.length+")":"नहीं मिले; body keys: "+Object.keys(q.body||{}).join(", "))+"; Content-Type: "+String(q.headers["content-type"]||"नहीं मिला")});const topic=String(q.body?.topic||"").trim().slice(0,120);if(!topic)return s.status(400).json({error:"Topic का नाम आवश्यक है"});const clean=[];for(let i=0;i<items.length;i++){const x=items[i]||{},opts=x.options,optsEn=Array.isArray(x.options_en)?x.options_en.map(v=>String(v||"").trim()):[];if(typeof x.question_hi!=="string"||!x.question_hi.trim()||!Array.isArray(opts)||opts.length!==4||opts.some(v=>typeof v!=="string"||!v.trim())||!Number.isInteger(Number(x.correct_index))||Number(x.correct_index)<0||Number(x.correct_index)>3)return s.status(400).json({error:"प्रश्न "+(i+1)+" में प्रश्न, चार विकल्प और सही उत्तर जाँचें"});clean.push({q:x.question_hi.trim(),en:String(x.question_en||"").trim(),options:opts.map(v=>v.trim()),options_en:optsEn,answer:Number(x.correct_index),explanation:String(x.explanation||""),explanation_en:String(x.explanation_en||"").trim(),topic});}const norm=v=>String(v||"").normalize("NFKC").toLocaleLowerCase("hi").replace(/[\\s\\p{P}]+/gu," ").trim();const existing=(await db.query("SELECT question_json FROM more_question_bank_additions WHERE unit=$1",[unit])).rows.map(x=>norm(x.question_json?.q));const seen=new Set(existing),fresh=[],duplicates=[];for(let i=0;i<clean.length;i++){const key=norm(clean[i].q);if(seen.has(key)){duplicates.push(i+1);continue;}seen.add(key);fresh.push(clean[i]);}const c=await db.pool.connect();try{await c.query("BEGIN");for(const item of fresh)await c.query("INSERT INTO more_question_bank_additions(unit,question_json) VALUES($1,$2)",[unit,JSON.stringify(item)]);await c.query("COMMIT");if(fresh.length)await createAppNotification({title:"More · Unit "+unit+" · "+topic,body:fresh.length+" नए प्रश्न अभ्यास के लिए उपलब्ध हैं। अभी अभ्यास शुरू करें।",unit,topic,targetUrl:"/more-revision-quiz.html?unit="+unit+"&topic="+encodeURIComponent(topic),eventType:"new_questions"});s.json({ok:true,unit,imported:fresh.length,skipped:duplicates.length,duplicateRows:duplicates});}catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}}));
app.put("/api/admin/question-bank/:unit/:index",requireAuth,requireAdmin,ar(async(q,s)=>{
 const unit=Number(q.params.unit),index=Number(q.params.index),x=q.body||{},mode=x.editLanguage==="en"?"en":"hi";
 const question=String(mode==="en"?(x.en||""):(x.q||"")).trim();
 const options=Array.isArray(mode==="en"?x.options_en:x.options)?(mode==="en"?x.options_en:x.options).map(v=>String(v||"").trim()):[];
 const answer=Number(x.answer);
 if(!Number.isInteger(unit)||unit<1||unit>10||!Number.isInteger(index)||index<0)return s.status(400).json({error:"Unit या प्रश्न क्रमांक सही नहीं है"});
 if(!question||options.length!==4||options.some(v=>!v)||!Number.isInteger(answer)||answer<0||answer>3)return s.status(400).json({error:"प्रश्न, चार विकल्प और सही उत्तर A-D आवश्यक हैं"});
 const hasHindi=value=>/[\u0900-\u097F]/.test(String(value||""));
 let bankVersion=String(x.bankVersion||"").trim(),canonical=null;
 try{
  const sourceFile=await supabase.storage.from(bucket).download("question-bank/bilingual-v8.json");
  if(!sourceFile.error&&sourceFile.data){
   const sourceQuestions=JSON.parse(await sourceFile.data.text());
   bankVersion=bankVersion||String(sourceQuestions[0]?._bankVersion||"");
   const grouped=Array.from({length:11},()=>[]);
   for(const item of sourceQuestions){const u=Number(item.unit);if(Number.isInteger(u)&&u>=1&&u<=10)grouped[u].push(item);}
   canonical=grouped[unit]?.[index]||null;
  }
 }catch(sourceError){console.warn("Could not load canonical question for edit:",sourceError.message);}
 const priorResult=await db.query("SELECT question_json FROM question_bank_edits WHERE unit=$1 AND question_index=$2",[unit,index]);
 const prior=priorResult.rows[0]?.question_json||{};
 // Start with the untouched bilingual source, then merge any valid previous edit.
 const base={...(canonical||prior||{})};
 if(prior&&Object.keys(prior).length){
  const priorQ=String(prior.q||"").trim(),priorEn=String(prior.en||"").trim();
  if(priorQ){
   if(hasHindi(priorQ)||!canonical)base.q=priorQ;
   else if(!priorEn||priorEn===String(canonical?.en||""))base.en=priorQ;
  }
  if(priorEn)base.en=priorEn;
  const priorOpts=Array.isArray(prior.options)?prior.options:[];
  const priorOptsEn=Array.isArray(prior.options_en)?prior.options_en:[];
  if(priorOpts.length===4){
   if(priorOpts.some(hasHindi)||!canonical)base.options=priorOpts;
   else if(!priorOptsEn.length||priorOptsEn.every(v=>!String(v||"").trim()))base.options_en=priorOpts;
  }
  if(priorOptsEn.length===4)base.options_en=priorOptsEn;
  if(prior.explanation!==undefined){
   if(hasHindi(prior.explanation)||!canonical)base.explanation=prior.explanation;
   else if(!prior.explanation_en)base.explanation_en=prior.explanation;
  }
  if(prior.explanation_en!==undefined)base.explanation_en=prior.explanation_en;
  if(prior.table_data&&typeof prior.table_data==="object")base.table_data=prior.table_data;
 }
 const value={
  q:mode==="hi"?question:String(base.q||x.q||"").trim(),
  en:mode==="en"?question:String(base.en||x.en||"").trim(),
  options:mode==="hi"?options:(Array.isArray(base.options)&&base.options.length===4?base.options:(Array.isArray(x.options)?x.options:[])),
  options_en:mode==="en"?options:(Array.isArray(base.options_en)&&base.options_en.length===4?base.options_en:(Array.isArray(x.options_en)?x.options_en:[])),
  answer,
  explanation:mode==="hi"?String(x.explanation||""):String(base.explanation||""),
  explanation_en:mode==="en"?String(x.explanation_en||""):String(base.explanation_en||""),
  table_data:x.table_data&&typeof x.table_data==="object"?x.table_data:(base.table_data&&typeof base.table_data==="object"?base.table_data:null),
  translation_status:(String(mode==="hi"?base.en||x.en||"":question).trim())?"done":"pending",
  _bankVersion:bankVersion||String(base._bankVersion||"")
 };
 await db.query("INSERT INTO question_bank_edits(unit,question_index,question_json,updated_at) VALUES($1,$2,$3,NOW()) ON CONFLICT(unit,question_index) DO UPDATE SET question_json=EXCLUDED.question_json,updated_at=NOW()",[unit,index,JSON.stringify(value)]);
 await createAppNotification({title:"यूनिट "+unit+" में प्रश्न सुधार",body:"प्रश्न क्रमांक "+(index+1)+" में त्रुटि/सामग्री अपडेट की गई है।",unit,targetUrl:"/pre2027-revision-quiz.html?unit="+unit+"&question="+index,eventType:"correction"});
 s.json({ok:true,editLanguage:mode,translation_status:value.translation_status});
}));
app.post("/api/admin/question-bank/:unit/:index",requireAuth,requireAdmin,ar(async(q,s)=>{const unit=Number(q.params.unit),index=Number(q.params.index),x=q.body||{};if(!Number.isInteger(unit)||unit<1||unit>10||!Number.isInteger(index)||index<0||index>10000)return s.status(400).json({error:"यूनिट या प्रश्न क्रमांक सही नहीं है"});if(typeof x.q!=="string"||!x.q.trim()||!Array.isArray(x.options)||x.options.length!==4||x.options.some(v=>typeof v!=="string"||!v.trim())||!Number.isInteger(+x.answer)||+x.answer<0||+x.answer>3)return s.status(400).json({error:"प्रश्न, चार विकल्प और सही उत्तर आवश्यक हैं"});const options=x.options.map(v=>String(v).trim()),explanation=String(x.explanation||"");const value={q:x.q.trim(),en:String(x.en||""),options,options_en:Array.isArray(x.options_en)?x.options_en:[],answer:+x.answer,explanation,explanation_en:String(x.explanation_en||""),translation_status:"pending",_bankVersion:"bilingual-v8"};await db.query("INSERT INTO question_bank_edits(unit,question_index,question_json,updated_at) VALUES($1,$2,$3,NOW()) ON CONFLICT(unit,question_index) DO UPDATE SET question_json=EXCLUDED.question_json,updated_at=NOW()",[unit,index,JSON.stringify(value)]);await createAppNotification({title:"यूनिट "+unit+" में प्रश्न सुधार",body:"प्रश्न क्रमांक "+(index+1)+" अपडेट किया गया है।",unit,targetUrl:"/pre2027-revision-quiz.html?unit="+unit+"&question="+index,eventType:"correction"});s.json({ok:true,unit,index,saved:true});}));
app.post("/api/admin/question-bank/:unit/:index/delete",requireAuth,requireAdmin,ar(async(q,s)=>{
 const unit=Number(q.params.unit),index=Number(q.params.index),bankVersion=String(q.body?.bankVersion||"");
 if(!Number.isInteger(unit)||unit<1||unit>10||!Number.isInteger(index)||index<0)return s.status(400).json({error:"Unit या प्रश्न क्रमांक सही नहीं है"});
 await db.query("INSERT INTO question_bank_edits(unit,question_index,question_json,updated_at) VALUES($1,$2,$3,NOW()) ON CONFLICT(unit,question_index) DO UPDATE SET question_json=EXCLUDED.question_json,updated_at=NOW()",[unit,index,JSON.stringify({__deleted:true,_bankVersion:bankVersion})]);
 s.json({ok:true,deleted:true});
}));
app.delete("/api/admin/question-bank/:unit/:index",requireAuth,requireAdmin,ar(async(q,s)=>{
 const unit=Number(q.params.unit),index=Number(q.params.index);
 if(!Number.isInteger(unit)||unit<1||unit>10||!Number.isInteger(index)||index<0)return s.status(400).json({error:"Unit या प्रश्न क्रमांक सही नहीं है"});
 await db.query("DELETE FROM question_bank_edits WHERE unit=$1 AND question_index=$2",[unit,index]);
 s.json({ok:true,restored:true});
}));
const exportAllQuestionBank=ar(async(q,s)=>{
 const sourcePaths=[
  path.join(__dirname,"../public/js/pre2027-revision-quiz.js"),
  path.join(__dirname,"../pre2027-revision-quiz.html"),
  path.join(__dirname,"../MPPSC_IQ_PRE2027_REVISION_UNIT_WISE_QUIZ_UPDATED-113.html")
 ].filter((p,i,a)=>fs.existsSync(p)&&a.indexOf(p)===i);
 const sources=sourcePaths.map(p=>fs.readFileSync(p,"utf8"));
 function readQuestionArray(source,marker){
  const markerAt=source.indexOf(marker);
  if(markerAt<0)return [];
  const start=source.indexOf("[",markerAt+marker.length);
  if(start<0)return [];
  let depth=0,quote="",escaped=false;
  for(let i=start;i<source.length;i++){
   const ch=source[i];
   if(quote){if(escaped)escaped=false;else if(ch==="\\")escaped=true;else if(ch===quote)quote="";continue;}
   if(ch==='"'||ch==="'"||ch==="\x60"){quote=ch;continue;}
   if(ch==="[")depth++;
   else if(ch==="]"){depth--;if(depth===0){try{return JSON.parse(source.slice(start,i+1));}catch(_){return [];}}}
  }
  return [];
 }
 function legacyUnit(markers){
  const candidates=sources.map(source=>markers.map(marker=>readQuestionArray(source,marker)).find(a=>a.length)||[]);
  return candidates.reduce((best,current)=>current.length>best.length?current:best,[]);
 }
 const units={
  1:legacyUnit(["const UNIT1_DATA="]),
  2:legacyUnit(["let DATA=","const UNIT2_DATA="]),
  3:legacyUnit(["const UNIT3_DATA="]),
  4:legacyUnit(["const UNIT4_DATA="]),
  5:legacyUnit(["const UNIT5_DATA="]),
  6:legacyUnit(["const UNIT6_DATA="]),
  7:legacyUnit(["const UNIT7_DATA="]),
  8:legacyUnit(["const UNIT8_DATA="]),
  9:legacyUnit(["const UNIT9_DATA="]),
  10:legacyUnit(["const UNIT10_DATA="])
 };
 const [added,edited]=await Promise.all([
  db.query("SELECT id,unit,question_json,created_at FROM question_bank_additions ORDER BY unit,id"),
  db.query("SELECT unit,question_index,question_json FROM question_bank_edits")
 ]);
 const additionCounts=Array(10).fill(0);
 for(const row of added.rows){
  const unit=Number(row.unit),item=row.question_json;
  if(unit<1||unit>10||!item||typeof item!=="object")continue;
  units[unit].push({...item,__source:"बाद में अपलोड",__additionId:Number(row.id),__createdAt:row.created_at});
  additionCounts[unit-1]++;
 }
 for(const row of edited.rows){
  const unit=Number(row.unit),index=Number(row.question_index),item=row.question_json;
  if(unit<1||unit>10||!Number.isInteger(index)||index<0||!units[unit][index]||!item||typeof item!=="object")continue;
  if(item.__deleted)units[unit][index]={...units[unit][index],__deleted:true};
  else units[unit][index]={...units[unit][index],...item,__source:units[unit][index].__source||"मूल प्रश्न बैंक",__deleted:false};
 }
 const result=Array.from({length:10},(_,i)=>{
  const all=units[i+1],visible=all.filter(x=>!x.__deleted);
  return {unit:i+1,source_count:all.length-additionCounts[i],addition_count:additionCounts[i],deleted_count:all.length-visible.length,count:visible.length,questions:visible};
 });
 s.set("Cache-Control","no-store");
 const total=result.reduce((n,x)=>n+x.count,0);
 if(q.query?.format==="xlsx"){
  const wb=XLSX.utils.book_new();
  const summary=[["UNIT","मूल प्रश्न","बाद में अपलोड","हटाए/छिपाए","Excel में शामिल"],...result.map(x=>["UNIT "+String(x.unit).padStart(2,"0"),x.source_count,x.addition_count,x.deleted_count,x.count]),["कुल","","","",total]];
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(summary),"SUMMARY");
  for(const unitData of result){
   const rows=[["क्रमांक","स्रोत","प्रश्न (हिंदी)","Question (English)","विकल्प A (हिंदी)","विकल्प B (हिंदी)","विकल्प C (हिंदी)","विकल्प D (हिंदी)","Option A (English)","Option B (English)","Option C (English)","Option D (English)","सही उत्तर","व्याख्या (हिंदी)","Explanation (English)"]];
   unitData.questions.forEach((x,i)=>{const o=Array.isArray(x.options)?x.options:[],oe=Array.isArray(x.options_en)?x.options_en:[],a=Number(x.answer);rows.push([i+1,x.__source||"मूल प्रश्न बैंक",x.q||"",x.en||"",o[0]||"",o[1]||"",o[2]||"",o[3]||"",oe[0]||"",oe[1]||"",oe[2]||"",oe[3]||"",Number.isInteger(a)&&a>=0&&a<4?String.fromCharCode(65+a):(x.answer??""),x.explanation||"",x.explanation_en||""]);});
   const ws=XLSX.utils.aoa_to_sheet(rows);ws["!cols"]=[{wch:9},{wch:20},{wch:55},{wch:55},{wch:32},{wch:32},{wch:32},{wch:32},{wch:32},{wch:32},{wch:32},{wch:32},{wch:14},{wch:55},{wch:55}];ws["!autofilter"]={ref:"A1:O"+Math.max(1,rows.length)};XLSX.utils.book_append_sheet(wb,ws,"UNIT "+String(unitData.unit).padStart(2,"0"));
  }
  const bytes=XLSX.write(wb,{bookType:"xlsx",type:"buffer"});
  s.set("Content-Type","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  s.set("Content-Disposition",'attachment; filename="MPPSC_IQ_All_Questions.xlsx"');
  s.set("Cache-Control","no-store");return s.send(bytes);
 }
 s.set("Cache-Control","no-store");s.json({ok:true,total,units:result});
});
app.get("/api/admin/question-bank/export-all",requireAuth,requireAdmin,exportAllQuestionBank);
app.get("/api/question-bank/export-all",exportAllQuestionBank);
app.get("/api/admin/question-bank",requireAuth,requireAdmin,ar(async(q,s)=>{const [counts,rows]=await Promise.all([db.query("SELECT unit,COUNT(*)::int count FROM question_bank_additions GROUP BY unit ORDER BY unit"),db.query("SELECT id,unit,question_json,created_at,ROW_NUMBER() OVER (PARTITION BY unit ORDER BY id ASC) AS question_no FROM question_bank_additions ORDER BY unit,id ASC")]);const totals=Array.from({length:10},(_,i)=>({unit:i+1,count:0}));for(const x of counts.rows)totals[Number(x.unit)-1].count=x.count;s.json({units:totals,questions:rows.rows});}));
app.put("/api/admin/question-bank/additions/:id",requireAuth,requireAdmin,ar(async(q,s)=>{const x=q.body||{},id=Number(q.params.id);if(!Number.isInteger(id)||id<1)return s.status(400).json({error:"प्रश्न ID सही नहीं है"});const question=String(x.q||"").trim(),options=Array.isArray(x.options)?x.options.map(v=>String(v||"").trim()):[],answer=Number(x.answer);if(!question||options.length!==4||options.some(v=>!v)||!Number.isInteger(answer)||answer<0||answer>3)return s.status(400).json({error:"प्रश्न, चार भरे हुए विकल्प और सही उत्तर (A-D) आवश्यक हैं"});const en=await translateQuestion({question,options,explanation:String(x.explanation||"")});const value={q:question,en:en?.question||String(x.en||""),options,options_en:en?.options||[],answer,explanation:String(x.explanation||""),explanation_en:en?.explanation||"",translation_status:en?"done":"pending"};const r=await db.query("UPDATE question_bank_additions SET question_json=$1 WHERE id=$2 RETURNING id,unit",[JSON.stringify(value),id]);if(!r.rowCount)return s.status(404).json({error:"प्रश्न नहीं मिला"});await createAppNotification({title:"यूनिट "+r.rows[0].unit+" में प्रश्न सुधार",body:"प्रश्न बैंक में एक प्रश्न अपडेट किया गया है।",unit:r.rows[0].unit,targetUrl:"/pre2027-revision-quiz.html?unit="+r.rows[0].unit,eventType:"correction"});s.json({ok:true,translation_status:value.translation_status});}));
app.delete("/api/admin/question-bank/additions/:id",requireAuth,requireAdmin,ar(async(q,s)=>{const r=await db.query("DELETE FROM question_bank_additions WHERE id=$1 RETURNING id",[Number(q.params.id)]);if(!r.rowCount)return s.status(404).json({error:"प्रश्न नहीं मिला"});s.json({ok:true});}));
app.post("/api/admin/question-bank/additions/:id/move",requireAuth,requireAdmin,ar(async(q,s)=>{const id=Number(q.params.id),unit=Number(q.body?.unit);if(!Number.isInteger(id)||id<1||!Number.isInteger(unit)||unit<1||unit>10)return s.status(400).json({error:"प्रश्न ID या Unit सही नहीं है"});const r=await db.query("UPDATE question_bank_additions SET unit=$1 WHERE id=$2 RETURNING id,unit",[unit,id]);if(!r.rowCount)return s.status(404).json({error:"प्रश्न नहीं मिला"});s.json({ok:true,id,unit});}));
app.post("/api/admin/question-bank/additions/bulk-delete",requireAuth,requireAdmin,ar(async(q,s)=>{const ids=Array.isArray(q.body?.ids)?[...new Set(q.body.ids.map(Number).filter(x=>Number.isInteger(x)&&x>0))]:[];if(!ids.length||ids.length>500)return s.status(400).json({error:"1 से 500 प्रश्न चुनें"});const r=await db.query("DELETE FROM question_bank_additions WHERE id=ANY($1::int[]) RETURNING id",[ids]);s.json({ok:true,deleted:r.rowCount});}));

app.post("/api/admin/question-bank/:unit/:index/delete",requireAuth,requireAdmin,ar(async(q,s)=>{const unit=Number(q.params.unit),index=Number(q.params.index);if(!Number.isInteger(unit)||unit<1||unit>10||!Number.isInteger(index)||index<0||index>10000)return s.status(400).json({error:"यूनिट या प्रश्न क्रमांक सही नहीं है"});await db.query("INSERT INTO question_bank_edits(unit,question_index,question_json,updated_at) VALUES($1,$2,$3,NOW()) ON CONFLICT(unit,question_index) DO UPDATE SET question_json=EXCLUDED.question_json,updated_at=NOW()",[unit,index,JSON.stringify({__deleted:true,_bankVersion:String(q.body?.bankVersion||"").trim()})]);s.json({ok:true,unit,index});}));
app.delete("/api/admin/question-bank/:unit/:index",requireAuth,requireAdmin,ar(async(q,s)=>{const unit=Number(q.params.unit),index=Number(q.params.index);if(!Number.isInteger(unit)||unit<1||unit>10||!Number.isInteger(index)||index<0||index>10000)return s.status(400).json({error:"यूनिट या प्रश्न क्रमांक सही नहीं है"});await db.query("DELETE FROM question_bank_edits WHERE unit=$1 AND question_index=$2",[unit,index]);s.json({ok:true,unit,index});}));
app.get("/api/admin/backup",requireAuth,requireAdmin,ar(async(_q,res)=>{
 const tables=["students","tests","questions","attempts","wrong_questions","resources","app_notifications","app_notification_reads","question_bank_edits","question_bank_additions","student_memberships","membership_payment_requests","announcements","support_tickets","question_bookmarks","question_reports","revision_quiz_bookmarks","revision_quiz_reports","revision_quiz_progress","revision_quiz_answers"];
 const backup={app:"MPPSC IQ",format_version:1,created_at:new Date().toISOString(),tables:{},assets:{question_bank_files:[]}};
 // Preserve the complete bundled revision-question source alongside database records.
 for(const relativePath of ["public/js/pre2027-revision-quiz.js","public/pre2027-revision-quiz.html"]){
  const absolutePath=path.join(__dirname,"..",relativePath);
  const content=fs.readFileSync(absolutePath,"utf8");
  if(!content.trim())throw new Error("Question Bank asset is empty: "+relativePath);
  backup.assets.question_bank_files.push({path:relativePath,bytes:Buffer.byteLength(content),sha256:crypto.createHash("sha256").update(content).digest("hex"),content});
 }
 for(const table of tables){
  const result=await db.query("SELECT * FROM "+table+" ORDER BY 1");
  backup.tables[table]=result.rows;
 }
 res.setHeader("Content-Type","application/json; charset=utf-8");
 res.setHeader("Content-Disposition",'attachment; filename="mppsc-iq-backup-'+new Date().toISOString().slice(0,10)+'.json"');
 res.send(JSON.stringify(backup));
}));
app.get("/api/support/mine",requireAuth,studentOnly,ar(async(q,s)=>{const r=await db.query("SELECT id,category,message,status,admin_reply,created_at,updated_at FROM support_tickets WHERE student_id=$1 ORDER BY id DESC LIMIT 50",[+q.auth.sub]);s.json(r.rows);}));
app.post("/api/support",requireAuth,studentOnly,ar(async(q,s)=>{const category=String(q.body?.category||"अन्य").trim().slice(0,60),message=String(q.body?.message||"").trim();if(message.length<5)return s.status(400).json({error:"कृपया समस्या कम से कम 5 अक्षरों में लिखें"});if(message.length>2000)return s.status(400).json({error:"समस्या 2000 अक्षरों तक लिखें"});const r=await db.query("INSERT INTO support_tickets(student_id,category,message) VALUES($1,$2,$3) RETURNING id,category,message,status,created_at",[+q.auth.sub,category,message]);s.status(201).json(r.rows[0]);}));
app.get("/api/admin/support",requireAuth,requireAdmin,ar(async(_q,s)=>{const r=await db.query("SELECT x.id,x.category,x.message,x.status,x.admin_reply,x.created_at,x.updated_at,st.name,st.username FROM support_tickets x JOIN students st ON st.id=x.student_id ORDER BY CASE WHEN x.status='open' THEN 0 ELSE 1 END,x.id DESC LIMIT 300");s.json(r.rows);}));
app.put("/api/admin/support/:id",requireAuth,requireAdmin,ar(async(q,s)=>{const status=String(q.body?.status||"open"),reply=String(q.body?.admin_reply||"").trim();if(!["open","in_progress","resolved"].includes(status))return s.status(400).json({error:"स्थिति मान्य नहीं है"});if(reply.length>2000)return s.status(400).json({error:"जवाब 2000 अक्षरों तक रखें"});const r=await db.query("UPDATE support_tickets SET status=$1,admin_reply=$2,updated_at=NOW() WHERE id=$3 RETURNING id,status,admin_reply,updated_at",[status,reply,+q.params.id]);if(!r.rowCount)return s.status(404).json({error:"सहायता अनुरोध नहीं मिला"});s.json(r.rows[0]);}));

function revisionQuestionPayload(body){const unit=Number(body?.unit),index=Number(body?.index),q=body?.question||{};const question=String(q.q||"").trim(),options=Array.isArray(q.options)?q.options.map(x=>String(x||"").trim()):[],answer=Number(q.answer);if(!Number.isInteger(unit)||unit<1||unit>10||!Number.isInteger(index)||index<0||!question||options.length!==4||options.some(x=>!x)||!Number.isInteger(answer)||answer<0||answer>3)throw Object.assign(new Error("प्रश्न डेटा मान्य नहीं है"),{status:400});const questionJson={q:question,en:String(q.en||""),options,answer};const questionKey=crypto.createHash("sha256").update(JSON.stringify([unit,question,options])).digest("hex");return {unit,index,questionJson,questionKey};}
app.get("/api/revision-bookmarks",requireAuth,studentOnly,ar(async(q,s)=>{const r=await db.query("SELECT question_key,unit,question_index,question_json,created_at FROM revision_quiz_bookmarks WHERE student_id=$1 ORDER BY created_at DESC",[+q.auth.sub]);s.json(r.rows);}));
app.post("/api/revision-bookmarks",requireAuth,studentOnly,ar(async(q,s)=>{const v=revisionQuestionPayload(q.body);await db.query("INSERT INTO revision_quiz_bookmarks(student_id,question_key,unit,question_index,question_json) VALUES($1,$2,$3,$4,$5) ON CONFLICT(student_id,question_key) DO NOTHING",[+q.auth.sub,v.questionKey,v.unit,v.index,JSON.stringify(v.questionJson)]);s.json({ok:true,question_key:v.questionKey});}));
app.delete("/api/revision-bookmarks/:key",requireAuth,studentOnly,ar(async(q,s)=>{await db.query("DELETE FROM revision_quiz_bookmarks WHERE student_id=$1 AND question_key=$2",[+q.auth.sub,String(q.params.key)]);s.json({ok:true});}));
app.post("/api/revision-question-reports",requireAuth,studentOnly,ar(async(q,s)=>{const v=revisionQuestionPayload(q.body),reason=String(q.body?.reason||"").trim().slice(0,500);if(!reason)return s.status(400).json({error:"समस्या लिखें"});const r=await db.query("INSERT INTO revision_quiz_reports(student_id,question_key,unit,question_index,question_json,reason) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",[+q.auth.sub,v.questionKey,v.unit,v.index,JSON.stringify(v.questionJson),reason]);s.status(201).json({ok:true,id:r.rows[0].id});}));
app.get("/api/revision-progress",requireAuth,studentOnly,ar(async(q,s)=>{const r=await db.query("SELECT performance_json,session_json,updated_at FROM revision_quiz_progress WHERE student_id=$1",[+q.auth.sub]);s.json(r.rows[0]||{performance_json:{questions:{},recent:[],history:[]},session_json:{}});}));
app.put("/api/revision-progress",requireAuth,studentOnly,ar(async(q,s)=>{const performance=q.body?.performance&&typeof q.body.performance==="object"&&!Array.isArray(q.body.performance)?q.body.performance:{questions:{},recent:[],history:[]};const session=q.body?.session&&typeof q.body.session==="object"&&!Array.isArray(q.body.session)?q.body.session:{};const bytes=Buffer.byteLength(JSON.stringify({performance,session}));if(bytes>1800000)return s.status(413).json({error:"प्रगति डेटा बहुत बड़ा है"});const questions=performance.questions&&typeof performance.questions==="object"&&!Array.isArray(performance.questions)?performance.questions:{};if(Object.keys(questions).length>30000)return s.status(400).json({error:"प्रश्न प्रगति सीमा से अधिक है"});const safePerformance={questions,recent:Array.isArray(performance.recent)?performance.recent.slice(-100):[],history:Array.isArray(performance.history)?performance.history.slice(-10000):[]};const unit=Number(session.activeUnit);const safeSession={activeUnit:Number.isInteger(unit)&&unit>=0&&unit<=12?unit:2,isMixedMode:!!session.isMixedMode,isUnitShuffled:!!session.isUnitShuffled,questionOrder:Array.isArray(session.questionOrder)?session.questionOrder.slice(0,30000).map(x=>String(x).slice(0,80)):[],answers:session.answers&&typeof session.answers==="object"&&!Array.isArray(session.answers)?Object.fromEntries(Object.entries(session.answers).slice(0,30000).filter(([k,v])=>/^\d+$/.test(k)&&Number.isInteger(Number(v))&&Number(v)>=0&&Number(v)<=3)): {},currentIndex:Math.max(0,Math.min(30000,Number(session.currentIndex)||0)),savedAt:Number(session.savedAt)||Date.now(),unitSessions:session.unitSessions&&typeof session.unitSessions==="object"&&!Array.isArray(session.unitSessions)?Object.fromEntries(Object.entries(session.unitSessions).slice(0,10).filter(([k,v])=>/^(?:[1-9]|10)$/.test(k)&&v&&typeof v==="object").map(([k,v])=>[k,{isUnitShuffled:!!v.isUnitShuffled,questionOrder:Array.isArray(v.questionOrder)?v.questionOrder.slice(0,30000).map(x=>String(x).slice(0,80)):[],answers:v.answers&&typeof v.answers==="object"&&!Array.isArray(v.answers)?Object.fromEntries(Object.entries(v.answers).slice(0,30000).filter(([a,b])=>/^\d+$/.test(a)&&Number.isInteger(Number(b))&&Number(b)>=0&&Number(b)<=3)): {},currentIndex:Math.max(0,Math.min(30000,Number(v.currentIndex)||0)),savedAt:Number(v.savedAt)||Date.now()}])):{}};await db.query("INSERT INTO revision_quiz_progress(student_id,performance_json,session_json,updated_at) VALUES($1,$2,$3,NOW()) ON CONFLICT(student_id) DO UPDATE SET performance_json=EXCLUDED.performance_json,session_json=EXCLUDED.session_json,updated_at=NOW()",[+q.auth.sub,JSON.stringify(safePerformance),JSON.stringify(safeSession)]);s.json({ok:true,updated_at:new Date().toISOString()});}));
app.get("/api/revision-answers",requireAuth,studentOnly,ar(async(q,s)=>{const r=await db.query("SELECT question_key,unit,question_index,selected_index,is_correct,updated_at FROM revision_quiz_answers WHERE student_id=$1 ORDER BY updated_at ASC",[+q.auth.sub]);s.json(r.rows);}));
app.post("/api/revision-answers",requireAuth,studentOnly,ar(async(q,s)=>{const v=revisionQuestionPayload(q.body),selected=Number(q.body?.selected);if(!Number.isInteger(selected)||selected<0||selected>3)return s.status(400).json({error:"चुना गया उत्तर मान्य नहीं है"});const r=await db.query("INSERT INTO revision_quiz_answers(student_id,question_key,unit,question_index,question_json,selected_index,is_correct,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,NOW()) ON CONFLICT(student_id,question_key) DO UPDATE SET question_index=EXCLUDED.question_index,question_json=EXCLUDED.question_json,selected_index=EXCLUDED.selected_index,is_correct=EXCLUDED.is_correct,updated_at=NOW() RETURNING question_key,updated_at",[+q.auth.sub,v.questionKey,v.unit,v.index,JSON.stringify(v.questionJson),selected,selected===v.questionJson.answer]);s.status(200).json({ok:true,question_key:r.rows[0].question_key,updated_at:r.rows[0].updated_at});}));
app.get("/api/admin/revision-question-reports",requireAuth,requireAdmin,ar(async(_q,s)=>{const r=await db.query("SELECT r.id,r.unit,r.question_index,r.question_json,r.reason,r.status,r.created_at,st.name student_name FROM revision_quiz_reports r JOIN students st ON st.id=r.student_id ORDER BY r.id DESC LIMIT 500");s.json(r.rows);}));
app.put("/api/admin/revision-question-reports/:id",requireAuth,requireAdmin,ar(async(q,s)=>{const status=String(q.body?.status||"open");if(!["open","in_progress","resolved"].includes(status))return s.status(400).json({error:"स्थिति मान्य नहीं है"});await db.query("UPDATE revision_quiz_reports SET status=$1,updated_at=NOW() WHERE id=$2",[status,+q.params.id]);s.json({ok:true,status});}));
app.get("/api/bookmarks",requireAuth,studentOnly,ar(async(q,s)=>{const r=await db.query("SELECT b.id bookmark_id,q.id,q.test_id,q.question_hi,q.question_en,q.options_json,q.correct_index,q.explanation,t.title test_title FROM question_bookmarks b JOIN questions q ON q.id=b.question_id JOIN tests t ON t.id=q.test_id WHERE b.student_id=$1 ORDER BY b.id DESC",[+q.auth.sub]);s.json(r.rows.map(x=>({...x,options:x.options_json})));}));
app.post("/api/bookmarks",requireAuth,studentOnly,ar(async(q,s)=>{const id=Number(q.body?.question_id);if(!Number.isInteger(id)||id<1)return s.status(400).json({error:"प्रश्न ID सही नहीं है"});const r=await db.query("INSERT INTO question_bookmarks(student_id,question_id) SELECT $1,q.id FROM questions q JOIN tests t ON t.id=q.test_id WHERE q.id=$2 AND t.published=TRUE ON CONFLICT(student_id,question_id) DO NOTHING RETURNING id",[+q.auth.sub,id]);if(!r.rowCount){const exists=await db.query("SELECT id FROM question_bookmarks WHERE student_id=$1 AND question_id=$2",[+q.auth.sub,id]);if(!exists.rowCount)return s.status(404).json({error:"प्रश्न उपलब्ध नहीं"});}s.json({ok:true});}));
app.delete("/api/bookmarks/:id",requireAuth,studentOnly,ar(async(q,s)=>{const r=await db.query("DELETE FROM question_bookmarks WHERE id=$1 AND student_id=$2 RETURNING id",[+q.params.id,+q.auth.sub]);if(!r.rowCount)return s.status(404).json({error:"बुकमार्क नहीं मिला"});s.json({ok:true});}));
app.post("/api/question-reports",requireAuth,studentOnly,ar(async(q,s)=>{const questionId=Number(q.body?.question_id),reason="विद्यार्थी द्वारा रिपोर्ट",details="";if(!Number.isInteger(questionId)||questionId<1)return s.status(400).json({error:"प्रश्न ID सही नहीं है"});const r=await db.query("INSERT INTO question_reports(student_id,test_id,question_id,reason,details) SELECT $1,q.test_id,q.id,$3,$4 FROM questions q JOIN tests t ON t.id=q.test_id WHERE q.id=$2 AND t.published=TRUE RETURNING id",[+q.auth.sub,questionId,reason,details]);if(!r.rowCount)return s.status(404).json({error:"प्रश्न उपलब्ध नहीं"});s.status(201).json({ok:true,id:r.rows[0].id});}));
app.get("/api/admin/question-reports",requireAuth,requireAdmin,ar(async(_q,s)=>{const r=await db.query("SELECT r.id,r.reason,r.details,r.status,r.created_at,r.question_id,r.test_id,q.question_hi,q.question_en,q.options_json,q.correct_index,q.explanation,t.title test_title,st.name student_name,st.username FROM question_reports r JOIN questions q ON q.id=r.question_id JOIN tests t ON t.id=r.test_id JOIN students st ON st.id=r.student_id ORDER BY CASE WHEN r.status='open' THEN 0 WHEN r.status='in_progress' THEN 1 ELSE 2 END,r.id DESC LIMIT 500");s.json(r.rows.map(x=>({...x,options:x.options_json})));}));
app.put("/api/admin/question-reports/:id",requireAuth,requireAdmin,ar(async(q,s)=>{const status=String(q.body?.status||"open");if(!["open","in_progress","resolved"].includes(status))return s.status(400).json({error:"स्थिति मान्य नहीं है"});const r=await db.query("UPDATE question_reports SET status=$1,updated_at=NOW() WHERE id=$2 RETURNING id,status",[status,+q.params.id]);if(!r.rowCount)return s.status(404).json({error:"रिपोर्ट नहीं मिली"});s.json(r.rows[0]);}));
app.get("/api/announcements",requireAuth,ar(async(_q,s)=>{const r=await db.query("SELECT id,title,body,created_at FROM announcements WHERE is_active=TRUE ORDER BY created_at DESC,id DESC LIMIT 10");s.json(r.rows);}));
app.get("/api/admin/announcements",requireAuth,requireAdmin,ar(async(_q,s)=>{const r=await db.query("SELECT id,title,body,is_active,created_at FROM announcements ORDER BY created_at DESC,id DESC LIMIT 100");s.json(r.rows);}));
app.post("/api/admin/announcements",requireAuth,requireAdmin,ar(async(q,s)=>{const title=String(q.body?.title||"").trim(),body=String(q.body?.body||"").trim();if(!title||!body)return s.status(400).json({error:"शीर्षक और सूचना दोनों आवश्यक हैं"});if(title.length>120||body.length>2000)return s.status(400).json({error:"शीर्षक 120 और सूचना 2000 अक्षरों तक रखें"});const r=await db.query("INSERT INTO announcements(title,body) VALUES($1,$2) RETURNING id,title,body,is_active,created_at",[title,body]);s.status(201).json(r.rows[0]);}));
app.delete("/api/admin/announcements/:id",requireAuth,requireAdmin,ar(async(q,s)=>{const r=await db.query("DELETE FROM announcements WHERE id=$1 RETURNING id",[Number(q.params.id)]);if(!r.rowCount)return s.status(404).json({error:"सूचना नहीं मिली"});s.json({ok:true});}));
app.get("/api/admin/overview",requireAuth,requireAdmin,ar(async(_q,s)=>{const r=await db.query("SELECT (SELECT COUNT(*) FROM students)::int students,(SELECT COUNT(*) FROM tests)::int tests,(SELECT COUNT(*) FROM questions)::int questions,(SELECT COUNT(*) FROM attempts)::int attempts");s.json(r.rows[0]);}));
app.get("/api/admin/analytics",requireAuth,requireAdmin,ar(async(_q,s)=>{const r=await db.query("SELECT st.id,st.name,st.username,st.telegram_id,COUNT(at.id)::int attempts,COALESCE(SUM(at.score),0)::int total_correct,COALESCE(SUM(at.total),0)::int total_questions,CASE WHEN SUM(at.total)>0 THEN ROUND(100.0*SUM(at.score)/SUM(at.total),1) ELSE 0 END average_percentage,MAX(at.created_at) last_attempt FROM students st LEFT JOIN attempts at ON at.student_id=st.id GROUP BY st.id ORDER BY attempts DESC,average_percentage DESC,st.id DESC");s.json(r.rows);}));
app.get("/api/leaderboard",requireAuth,studentOnly,ar(async(q,s)=>{const r=await db.query("WITH stats AS (SELECT st.id,st.name,COUNT(a.id)::int attempts,COALESCE(SUM(a.score),0)::int total_correct,COALESCE(SUM(a.total),0)::int total_questions,CASE WHEN SUM(a.total)>0 THEN ROUND(100.0*SUM(a.score)/SUM(a.total),1) ELSE 0 END average_percentage FROM students st JOIN attempts a ON a.student_id=st.id GROUP BY st.id), ranked AS (SELECT *,DENSE_RANK() OVER(ORDER BY average_percentage DESC,attempts DESC,total_correct DESC) rank FROM stats) SELECT * FROM ranked ORDER BY rank,id LIMIT 50");const mine=await db.query("WITH stats AS (SELECT st.id,st.name,COUNT(a.id)::int attempts,CASE WHEN SUM(a.total)>0 THEN ROUND(100.0*SUM(a.score)/SUM(a.total),1) ELSE 0 END average_percentage,COALESCE(SUM(a.score),0)::int total_correct FROM students st JOIN attempts a ON a.student_id=st.id GROUP BY st.id), ranked AS (SELECT *,DENSE_RANK() OVER(ORDER BY average_percentage DESC,attempts DESC,total_correct DESC) rank FROM stats) SELECT * FROM ranked WHERE id=$1",[+q.auth.sub]);s.json({leaders:r.rows,me:mine.rows[0]||null});}));
app.get("/api/admin/student-performance",requireAuth,requireAdmin,ar(async(_q,s)=>{const r=await db.query("SELECT st.id AS student_id,t.unit,COUNT(a.id)::int attempts,COALESCE(SUM(a.score),0)::int total_correct,COALESCE(SUM(a.total),0)::int total_questions,CASE WHEN SUM(a.total)>0 THEN ROUND(100.0*SUM(a.score)/SUM(a.total),1) ELSE 0 END average_percentage,MAX(a.created_at) last_attempt FROM students st JOIN attempts a ON a.student_id=st.id JOIN tests t ON t.id=a.test_id GROUP BY st.id,t.unit ORDER BY st.id,average_percentage ASC");s.json(r.rows);}));
app.get("/api/admin/students",requireAuth,requireAdmin,ar(async(_q,s)=>{const r=await db.query("SELECT id,name,telegram_id,username,created_at FROM students ORDER BY id DESC");s.json(r.rows);}));app.get("/api/admin/students/export.xlsx",requireAuth,requireAdmin,ar(async(_q,s)=>{
 const [students,units]=await Promise.all([
  db.query("SELECT st.id,st.name,st.username,st.telegram_id,st.created_at,COUNT(a.id)::int attempts,COALESCE(SUM(a.score),0)::int total_correct,COALESCE(SUM(a.total),0)::int total_questions,CASE WHEN SUM(a.total)>0 THEN ROUND(100.0*SUM(a.score)/SUM(a.total),1) ELSE 0 END average_percentage,MAX(a.created_at) last_attempt FROM students st LEFT JOIN attempts a ON a.student_id=st.id GROUP BY st.id ORDER BY st.id DESC"),
  db.query("SELECT st.name,st.telegram_id,t.unit,COUNT(a.id)::int attempts,COALESCE(SUM(a.score),0)::int total_correct,COALESCE(SUM(a.total),0)::int total_questions,CASE WHEN SUM(a.total)>0 THEN ROUND(100.0*SUM(a.score)/SUM(a.total),1) ELSE 0 END average_percentage FROM students st JOIN attempts a ON a.student_id=st.id JOIN tests t ON t.id=a.test_id GROUP BY st.id,st.name,st.telegram_id,t.unit ORDER BY st.id DESC,t.unit")
 ]);
 const wb=XLSX.utils.book_new();
 const summary=students.rows.map(x=>({"विद्यार्थी ID":x.id,"नाम":x.name,"Username":x.username||"","Telegram ID":x.telegram_id,"पंजीकरण तिथि":x.created_at,"कुल टेस्ट":x.attempts,"कुल सही उत्तर":x.total_correct,"कुल प्रश्न":x.total_questions,"औसत प्रतिशत":Number(x.average_percentage),"अंतिम टेस्ट":x.last_attempt||""}));
 const unitRows=units.rows.map(x=>({"नाम":x.name,"Telegram ID":x.telegram_id,"Unit":x.unit||"अन्य","टेस्ट प्रयास":x.attempts,"सही उत्तर":x.total_correct,"कुल प्रश्न":x.total_questions,"औसत प्रतिशत":Number(x.average_percentage)}));
 XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(summary),"Student Summary");
 XLSX.utils.book_append_sheet(wb,XLSX.utils.json_to_sheet(unitRows),"Unit Performance");
 const buffer=XLSX.write(wb,{type:"buffer",bookType:"xlsx"});
 s.setHeader("Content-Type","application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
 s.setHeader("Content-Disposition",'attachment; filename="MPPSC-IQ-Student-Progress.xlsx"');
 s.send(buffer);
}));
app.get("/api/admin/students/:id/profile",requireAuth,requireAdmin,ar(async(q,s)=>{
 const id=Number(q.params.id);if(!Number.isInteger(id)||id<1)return s.status(400).json({error:"विद्यार्थी ID सही नहीं है"});
 const student=(await db.query("SELECT id,name,telegram_id,username,created_at FROM students WHERE id=$1",[id])).rows[0];
 if(!student)return s.status(404).json({error:"विद्यार्थी नहीं मिला"});
 const [summary,attempts,units,membership,wrong]=await Promise.all([
  db.query("SELECT COUNT(*)::int attempts,COALESCE(SUM(score),0)::int total_correct,COALESCE(SUM(total),0)::int total_questions,CASE WHEN SUM(total)>0 THEN ROUND(100.0*SUM(score)/SUM(total),1) ELSE 0 END average_percentage,MAX(created_at) last_attempt FROM attempts WHERE student_id=$1",[id]),
  db.query("SELECT a.id,a.score,a.total,CASE WHEN a.total>0 THEN ROUND(100.0*a.score/a.total,1) ELSE 0 END percentage,a.created_at,t.title,t.unit FROM attempts a JOIN tests t ON t.id=a.test_id WHERE a.student_id=$1 ORDER BY a.created_at DESC,a.id DESC LIMIT 100",[id]),
  db.query("SELECT t.unit,COUNT(a.id)::int attempts,COALESCE(SUM(a.score),0)::int total_correct,COALESCE(SUM(a.total),0)::int total_questions,CASE WHEN SUM(a.total)>0 THEN ROUND(100.0*SUM(a.score)/SUM(a.total),1) ELSE 0 END average_percentage FROM attempts a JOIN tests t ON t.id=a.test_id WHERE a.student_id=$1 GROUP BY t.unit ORDER BY t.unit",[id]),
  db.query("SELECT status,batch,starts_at,ends_at,amount_inr,updated_at FROM student_memberships WHERE student_id=$1",[id]),
  db.query("SELECT COUNT(*)::int count FROM wrong_questions WHERE student_id=$1",[id])
 ]);
 s.json({student,summary:summary.rows[0],attempts:attempts.rows,units:units.rows,membership:membership.rows[0]||{status:"inactive"},wrong_questions:wrong.rows[0]?.count||0});
}));
app.post("/api/tests/:id/import-text",requireAuth,requireAdmin,ar(async(q,s)=>{
 const raw=String(q.body?.text||"").replace(/\r\n?/g,"\n").trim();
 if(!raw)return s.status(400).json({error:"प्रश्नों का Text Paste करें"});
 if(raw.length>1500000)return s.status(413).json({error:"Text बहुत बड़ा है। इसे छोटे भागों में Import करें।"});
 const clean=raw.replace(/\*\*/g,"");
 const blocks=clean.split(/(?=^\s*(?:प्रश्न|Question)\s*\d+\s*[.):])/mi).map(x=>x.trim()).filter(Boolean);
 const parsed=[],bad=[];
 for(let i=0;i<blocks.length;i++){
  const block=blocks[i].replace(/^\s*(?:प्रश्न|Question)\s*\d+\s*[.):]\s*/i,"").trim();
  const ansRe=/(?:उत्तर|सही\s*उत्तर|Answer|Correct\s*Answer)\s*[:：\-]?\s*\(?\s*([A-D])\s*\)?/i;
  const ans=ansRe.exec(block);
  if(!ans){bad.push({number:i+1,reason:"उत्तर: (A/B/C/D) नहीं मिला"});continue;}
  const optionArea=block.slice(0,ans.index);
  const optionRe=/\(\s*([A-D])\s*\)\s*/gi;
  const marks=[...optionArea.matchAll(optionRe)];
  const question=(marks.length?optionArea.slice(0,marks[0].index):"").trim();
  const options=["A","B","C","D"].map(letter=>{
   const m=marks.find(x=>x[1].toUpperCase()===letter);
   if(!m)return "";
   const next=marks.find(x=>x.index>m.index);
   return optionArea.slice(m.index+m[0].length,next?next.index:optionArea.length).replace(/\s+/g," ").trim();
  });
  const explanation=block.slice(ans.index+ans[0].length).replace(/^\s*(?:व्याख्या|Explanation)?\s*[:：\-]?\s*/i,"").trim().replace(/\*+$/,"").trim();
  if(!question||options.some(x=>!x)||marks.length!==4){bad.push({number:i+1,reason:"प्रश्न और (A), (B), (C), (D) के चारों विकल्प स्पष्ट नहीं मिले"});continue;}
  parsed.push({question,options,answer:ans[1].toUpperCase().charCodeAt(0)-65,explanation});
 }
 if(!parsed.length)return s.status(400).json({error:"कोई वैध प्रश्न नहीं मिला। प्रश्न 1., (A), (B), (C), (D), उत्तर: (B) वाला Format रखें।",skipped:bad});
 const testId=Number(q.params.id);
 const c=await db.pool.connect();let startOrder=0;
 try{
  await c.query("BEGIN");
  const test=await c.query("SELECT id FROM tests WHERE id=$1 FOR UPDATE",[testId]);
  if(!test.rowCount){await c.query("ROLLBACK");return s.status(404).json({error:"चुना हुआ Unit/Test नहीं मिला"});}
  const mx=await c.query("SELECT COALESCE(MAX(sort_order),0)::int AS n FROM questions WHERE test_id=$1",[testId]);startOrder=mx.rows[0].n;
  const translations=await translateMany(parsed.map(x=>({question_hi:x.question,options:x.options,explanation:x.explanation})));
  for(let i=0;i<parsed.length;i++){const x=parsed[i],en=translations[i];await c.query("INSERT INTO questions(test_id,question_hi,question_en,options_json,options_en,correct_index,explanation,explanation_en,translation_status,sort_order) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",[testId,x.question,en?.question||"",JSON.stringify(x.options),JSON.stringify(en?.options||[]),x.answer,x.explanation,en?.explanation||"",en?"done":"pending",startOrder+i+1]);}
  const total=await c.query("SELECT COUNT(*)::int AS n FROM questions WHERE test_id=$1",[testId]);
  await c.query("COMMIT");
  s.json({imported:parsed.length,skipped:bad.length,total:total.rows[0].n,skippedDetails:bad.slice(0,30)});
 }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
}));
app.post("/api/tests/:id/import-bulk",requireAuth,requireAdmin,ar(async(q,s)=>{
 const testId=Number(q.params.id),items=q.body?.questions;
 if(!Number.isInteger(testId)||testId<1)return s.status(400).json({error:"टेस्ट ID सही नहीं है"});
 if(!Array.isArray(items)||!items.length||items.length>1000)return s.status(400).json({error:"1 से 1000 वैध प्रश्न भेजें"});
 const c=await db.pool.connect();let imported=0,duplicates=0,skipped=0;
 const norm=v=>String(v||"").normalize("NFKC").toLocaleLowerCase("hi").replace(/[\\s\\p{P}]+/gu," ").trim();
 try{await c.query("BEGIN");const test=await c.query("SELECT id FROM tests WHERE id=$1 FOR UPDATE",[testId]);if(!test.rowCount){await c.query("ROLLBACK");return s.status(404).json({error:"चुना हुआ टेस्ट नहीं मिला"});}const existing=await c.query("SELECT question_hi FROM questions WHERE test_id=$1",[testId]);const seen=new Set(existing.rows.map(x=>norm(x.question_hi)));const max=await c.query("SELECT COALESCE(MAX(sort_order),0)::int n FROM questions WHERE test_id=$1",[testId]);let order=max.rows[0].n;
 const fresh=[];for(const x of items){if(!x||typeof x.question_hi!=="string"||!x.question_hi.trim()||!Array.isArray(x.options)||x.options.length!==4||x.options.some(v=>typeof v!=="string"||!v.trim())||!Number.isInteger(Number(x.correct_index))||Number(x.correct_index)<0||Number(x.correct_index)>3){skipped++;continue;}const key=norm(x.question_hi);if(seen.has(key)){duplicates++;continue;}seen.add(key);fresh.push({...x,question_hi:x.question_hi.trim(),options:x.options.map(v=>String(v).trim()),options_en:Array.isArray(x.options_en)?x.options_en.map(v=>String(v||"").trim()):[],question_en:String(x.question_en||"").trim(),explanation:String(x.explanation||""),explanation_en:String(x.explanation_en||"")});}
 const needsTranslation=fresh.map((x,i)=>({x,i})).filter(({x})=>!x.question_en||x.options_en.length!==4||x.options_en.some(v=>!v));
 const translations=needsTranslation.length?await translateMany(needsTranslation.map(({x})=>({question_hi:x.question_hi,options:x.options,explanation:x.explanation}))):[];
 const translatedByIndex=new Map(needsTranslation.map(({i},j)=>[i,translations[j]]));
 const rows=fresh.map((x,i)=>{const en=translatedByIndex.get(i);const questionEn=x.question_en||(en?.question||"");const optionsEn=x.options_en.length===4&&x.options_en.every(Boolean)?x.options_en:(en?.options||[]);const explanationEn=x.explanation_en||(en?.explanation||"");const complete=!!questionEn&&optionsEn.length===4&&optionsEn.every(Boolean);return {x,questionEn,optionsEn,explanationEn,status:complete?"done":"pending"};});
 if(rows.length){const values=[testId,rows.map(r=>r.x.question_hi),rows.map(r=>r.questionEn),rows.map(r=>JSON.stringify(r.x.options)),rows.map(r=>JSON.stringify(r.optionsEn)),rows.map(r=>Number(r.x.correct_index)),rows.map(r=>r.x.explanation),rows.map(r=>r.explanationEn),rows.map(r=>r.status),rows.map((_,i)=>order+i+1)];
 const inserted=await c.query("INSERT INTO questions(test_id,question_hi,question_en,options_json,options_en,correct_index,explanation,explanation_en,translation_status,sort_order) SELECT $1,u.question_hi,u.question_en,u.options_json::jsonb,u.options_en::jsonb,u.correct_index,u.explanation,u.explanation_en,u.translation_status,u.sort_order FROM unnest($2::text[],$3::text[],$4::text[],$5::text[],$6::integer[],$7::text[],$8::text[],$9::text[],$10::integer[]) AS u(question_hi,question_en,options_json,options_en,correct_index,explanation,explanation_en,translation_status,sort_order)",values);imported=inserted.rowCount;}
 await c.query("COMMIT");s.json({ok:true,imported,duplicates,skipped,total:items.length});
 }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
}));
app.post("/api/tests/:id/import-xlsx",requireAuth,requireAdmin,uploadSpreadsheet.single("file"),ar(async(q,s)=>{if(!q.file)return s.status(400).json({error:"Excel फाइल चुनें"});if(!/\.(xlsx|xls)$/i.test(q.file.originalname||""))return s.status(415).json({error:"केवल XLS या XLSX फाइल स्वीकार है"});const wb=XLSX.read(q.file.buffer,{type:"buffer",cellFormula:false,cellHTML:false,sheetRows:10001}),sheetName=wb.SheetNames?.[0];if(!sheetName)return s.status(400).json({error:"Excel शीट खाली या अमान्य है"});const rows=XLSX.utils.sheet_to_json(wb.Sheets[sheetName],{defval:""});if(rows.length>10000)return s.status(413).json({error:"एक बार में अधिकतम 10,000 प्रश्न आयात करें"});const pick=(r,keys)=>{const k=Object.keys(r).find(x=>keys.includes(x.trim().toLowerCase()));return k?r[k]:"";},map={A:0,B:1,C:2,D:3,"1":0,"2":1,"3":2,"4":3};let imported=0,skipped=0;const parsed=[];for(let i=0;i<rows.length;i++){const r=rows[i],qh=String(pick(r,["question_hi","question","प्रश्न"])||"").trim(),opts=["a","b","c","d"].map(k=>String(pick(r,[k,"option_"+k])||"").trim()),a=map[String(pick(r,["answer","correct_answer","उत्तर"])||"").trim().toUpperCase()];if(!qh||opts.some(x=>!x)||a===undefined){skipped++;continue;}parsed.push({qh,opts,a,ex:String(pick(r,["explanation","व्याख्या"])||""),en:String(pick(r,["question_en"])||""),order:i});}const translations=await translateMany(parsed.map(x=>({question_hi:x.qh,options:x.opts,explanation:x.ex})));const c=await db.pool.connect();try{await c.query("BEGIN");for(let i=0;i<parsed.length;i++){const x=parsed[i],en=translations[i];await c.query("INSERT INTO questions(test_id,question_hi,question_en,options_json,options_en,correct_index,explanation,explanation_en,translation_status,sort_order) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",[+q.params.id,x.qh,en?.question||x.en,JSON.stringify(x.opts),JSON.stringify(en?.options||[]),x.a,x.ex,en?.explanation||"",en||x.en?"done":"pending",x.order]);imported++;}await c.query("COMMIT");}catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}s.json({imported,skipped,total:rows.length});}));
app.get("/api/sureshot",requireAuth,ar(async(q,s)=>{const unit=String(q.query.unit||"").trim();const r=unit?await db.query("SELECT id,title,category,unit,question,options_json,answer_index,explanation_title,explanation_rows_json,sort_order,created_at FROM sureshot_questions WHERE published=TRUE AND unit=$1 ORDER BY sort_order,id",[unit]):await db.query("SELECT id,title,category,unit,question,options_json,answer_index,explanation_title,explanation_rows_json,sort_order,created_at FROM sureshot_questions WHERE published=TRUE ORDER BY unit,sort_order,id");s.json(r.rows);}));
app.get("/api/admin/sureshot",requireAuth,requireAdmin,ar(async(_q,s)=>{const r=await db.query("SELECT id,title,category,unit,question,options_json,answer_index,explanation_title,explanation_rows_json,published,sort_order,created_at FROM sureshot_questions ORDER BY unit,sort_order,id DESC");s.json(r.rows);}));
app.post("/api/admin/sureshot",requireAuth,requireAdmin,ar(async(q,s)=>{const x=q.body||{},title=String(x.title||"").trim(),unit=/^(?:Unit (?:[1-9]|10)|PYQs|सामान्य)$/.test(String(x.unit||""))?String(x.unit):"Unit 1",category=["मध्यप्रदेश","राष्ट्रीय"].includes(String(x.category||""))?String(x.category):"मध्यप्रदेश",question=String(x.question||"").trim(),options=Array.isArray(x.options)?x.options.map(v=>String(v||"").trim()):[],answer=Number(x.answer_index),rows=Array.isArray(x.explanation_rows)?x.explanation_rows.map(r=>({left:String(r.left||"").trim(),right:String(r.right||"").trim()})).filter(r=>r.left||r.right):[];if(!question||options.length!==4||options.some(v=>!v)||!Number.isInteger(answer)||answer<0||answer>3)return s.status(400).json({error:"प्रश्न, चार विकल्प और सही उत्तर भरें"});if(rows.some(r=>!r.left||!r.right))return s.status(400).json({error:"व्याख्या टेबल की हर पंक्ति के दोनों कॉलम भरें"});const r=await db.query("INSERT INTO sureshot_questions(title,category,unit,question,options_json,answer_index,explanation_title,explanation_rows_json,published,sort_order) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",[title,category,unit,question,JSON.stringify(options),answer,String(x.explanation_title||"महत्वपूर्ण तथ्य"),JSON.stringify(rows),x.published!==false,Number(x.sort_order)||0]);s.json({id:r.rows[0].id});}));
app.put("/api/admin/sureshot/:id",requireAuth,requireAdmin,ar(async(q,s)=>{const id=Number(q.params.id),x=q.body||{};if(!Number.isInteger(id)||id<1)return s.status(400).json({error:"प्रश्न ID गलत है"});const r=await db.query("UPDATE sureshot_questions SET published=$1,updated_at=NOW() WHERE id=$2 RETURNING id",[!!x.published,id]);if(!r.rowCount)return s.status(404).json({error:"प्रश्न नहीं मिला"});s.json({ok:true});}));
app.delete("/api/admin/sureshot/:id",requireAuth,requireAdmin,ar(async(q,s)=>{const r=await db.query("DELETE FROM sureshot_questions WHERE id=$1 RETURNING id",[Number(q.params.id)]);if(!r.rowCount)return s.status(404).json({error:"प्रश्न नहीं मिला"});s.json({ok:true});}));
app.post("/api/revision-content",requireAuth,requireAdmin,ar(async(q,s)=>{
 const x=q.body||{},title=String(x.title||"").trim(),content=String(x.content||"").trim();
 if(!title)return s.status(400).json({error:"शीर्षक / टॉपिक आवश्यक है"});
 if(!content)return s.status(400).json({error:"प्रश्नों का Text खाली है"});
 if(content.length>1500000)return s.status(413).json({error:"Text सामग्री अधिकतम 1.5 MB तक रखें"});
 const r=await db.query("INSERT INTO resources(title,unit,category,resource_type,content,file_path,published) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id",[title,"Revision","Revision","text",content,null,true]);
 s.status(201).json({id:r.rows[0].id});
}));
app.get("/api/resources",requireAuth,ar(async(_q,s)=>{const r=await db.query("SELECT id,title,unit,category,resource_type,content,file_path,published,created_at FROM resources WHERE published=TRUE ORDER BY category,id DESC");s.json(r.rows);}));
app.get("/api/admin/resources",requireAuth,requireAdmin,ar(async(_q,s)=>{const r=await db.query("SELECT id,title,unit,category,resource_type,content,file_path,published,created_at FROM resources ORDER BY category,id DESC");s.json(r.rows);}));
app.post("/api/resources",requireAuth,requireAdmin,upload.single("file"),ar(async(q,s)=>{
 const x=q.body||{},type=String(x.resource_type||"pdf").toLowerCase(),title=String(x.title||"").trim(),category=String(x.category||x.unit||"").trim(),destination=String(x.destination||"main")==="more"?"more":"main";let content=String(x.content||"");
 if(!["pdf","text","html"].includes(type))return s.status(400).json({error:"PDF, Text या HTML चुनें"});
 if(!title||!category)return s.status(400).json({error:"शीर्षक और Category दोनों आवश्यक हैं"});
 if((type==="pdf"||type==="html")&&!q.file)return s.status(400).json({error:type==="html"?"HTML फाइल चुनें":"PDF फाइल चुनें"});
 if(type==="text"&&q.file)return s.status(400).json({error:"Text Notes के लिए फाइल नहीं, Content बॉक्स भरें"});
 if(type==="text"&&!content.trim())return s.status(400).json({error:"Content खाली है"});
 if(type==="html"){if(!/\.(html?|htm)$/i.test(q.file.originalname||""))return s.status(415).json({error:"केवल .html या .htm फाइल स्वीकार है"});content=q.file.buffer.toString("utf8");if(!content.trim())return s.status(400).json({error:"HTML फाइल खाली है"});}
 if(content.length>1500000)return s.status(413).json({error:"Text/HTML सामग्री अधिकतम 1.5 MB तक रखें"});
 let filePath=null;
 if(type==="pdf"){
  if(!/\.pdf$/i.test(q.file.originalname||""))return s.status(415).json({error:"केवल PDF फाइल स्वीकार है"});
  filePath=Date.now()+"-"+path.basename(q.file.originalname).replace(/[^\\w.-]/g,"_");
  const {error}=await supabase.storage.from(bucket).upload(filePath,q.file.buffer,{contentType:"application/pdf",upsert:false});if(error)throw error;
 }
 const r=await db.query("INSERT INTO resources(title,unit,category,resource_type,content,file_path,published) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id",[title,destination==="more"?"more-notes":category,category,type,type==="pdf"?"":content,filePath,x.published!=="false"]);
 s.status(201).json({id:r.rows[0].id});
}));
app.put("/api/admin/resources/:id",requireAuth,requireAdmin,ar(async(q,s)=>{
 const id=Number(q.params.id),x=q.body||{},title=String(x.title||"").trim(),category=String(x.category||"").trim(),destination=String(x.destination||"main")==="more"?"more":"main",type=String(x.resource_type||"").toLowerCase(),content=String(x.content||"");
 if(!Number.isInteger(id)||id<1)return s.status(400).json({error:"Resource ID गलत है"});
 if(!title||!category||!["pdf","text","html"].includes(type))return s.status(400).json({error:"शीर्षक, Category और प्रकार आवश्यक हैं"});
 if(type!=="pdf"&&!content.trim())return s.status(400).json({error:"Content खाली है"});
 if(content.length>1500000)return s.status(413).json({error:"Content अधिकतम 1.5 MB तक रखें"});
 const r=await db.query("UPDATE resources SET title=$1,unit=$2,category=$3,resource_type=$4,content=$5,published=$6 WHERE id=$7 RETURNING id",[title,destination==="more"?"more-notes":category,category,type,type==="pdf"?"":content,x.published!==false,id]);
 if(!r.rowCount)return s.status(404).json({error:"Notes सामग्री नहीं मिली"});
 s.json({ok:true});
}));
app.delete("/api/admin/resources/:id",requireAuth,requireAdmin,ar(async(q,s)=>{
 const id=Number(q.params.id),r=await db.query("DELETE FROM resources WHERE id=$1 RETURNING id,file_path",[id]);
 if(!r.rowCount)return s.status(404).json({error:"Notes सामग्री नहीं मिली"});
 if(r.rows[0].file_path){const {error}=await supabase.storage.from(bucket).remove([r.rows[0].file_path]);if(error)console.warn("Resource storage cleanup:",error.message);}
 s.json({ok:true});
}));
app.get("/uploads/:file",requireAuth,ar(async(q,s)=>{
 const file=String(q.params.file||"");
 if(!file||file.includes("/")||file.includes("\\"))return s.status(400).json({error:"File path गलत है"});
 const {data,error}=await supabase.storage.from(bucket).download(file);
 if(error||!data)return s.status(404).json({error:"PDF फ़ाइल नहीं मिली"});
 const buffer=Buffer.from(await data.arrayBuffer());
 if(buffer.length<5||buffer.subarray(0,4).toString("ascii")!=="%PDF")return s.status(415).json({error:"Storage में वैध PDF नहीं है"});
 s.set({"Content-Type":"application/pdf","Content-Length":String(buffer.length),"Content-Disposition":"inline","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"});
 s.status(200).send(buffer);
}));
// PWA app-shell headers: keep the existing quiz HTML and UI unchanged.
app.get("/",(q,s,n)=>{
  // Resolve authenticated role on the server before rendering the login gate.
  let session=null;
  try{
    const cookies=Object.fromEntries((q.headers.cookie||"").split(";").map(x=>x.trim()).filter(Boolean).map(x=>{const i=x.indexOf("=");return [x.slice(0,i),decodeURIComponent(x.slice(i+1))]}));
    if(cookies.mppsc_iq_token) session=require("jsonwebtoken").verify(cookies.mppsc_iq_token,secret,{issuer:"mppsc-iq"});
  }catch(_e){}
  const file=path.join(__dirname,"..","public","index.html");
  require("node:fs").readFile(file,"utf8",(err,html)=>{
    if(err)return n(err);
    const head='<link rel="manifest" href="/manifest.webmanifest"><meta name="theme-color" content="#0b203d"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="MPPSC IQ"><link rel="apple-touch-icon" href="/icons/mppsc-iq.svg"><meta name="mobile-web-app-capable" content="yes"><script src="https://telegram.org/js/telegram-web-app.js"></script><script>try{const w=window.Telegram&&window.Telegram.WebApp;if(w){w.ready();w.expand();try{w.setHeaderColor("#0b203d");w.setBackgroundColor("#ffffff")}catch(e){}document.documentElement.classList.add("telegram-mini-app");window.MPPSC_IQ_TELEGRAM=true;window.MPPSC_IQ_TG_USER=w.initDataUnsafe&&w.initDataUnsafe.user||null;}}catch(e){console.warn("Telegram Mini App initialization:",e)}</script><script>window.__MPPSC_TG_AUTH_PROMISE=(async()=>{const w=window.Telegram&&window.Telegram.WebApp;if(!w)return;let loggedOut=false;try{loggedOut=sessionStorage.getItem("mppsc_iq_logged_out")==="1"}catch(e){}if(loggedOut){console.info("Auto-login paused after explicit logout.");return;}if(!w.initData){console.warn("Telegram Mini App initData is missing. Open from the Telegram bot Mini App button.");return;}const me=await fetch("/api/me",{credentials:"same-origin",cache:"no-store"});if(me.ok)return;const r=await fetch("/api/auth/telegram",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",cache:"no-store",body:JSON.stringify({initData:w.initData})});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||"Telegram Mini App login failed");return d;})();</script>';
    const boot='<script>if("serviceWorker" in navigator){window.addEventListener("load",()=>navigator.serviceWorker.register("/sw.js").catch(()=>{}));}</script>';
    let page=html;
    if(!/rel=["']manifest["']/.test(page)) page=page.replace(/<head[^>]*>/i,m=>m+head);
    else if(!page.includes("telegram-web-app.js")) page=page.replace(/<head[^>]*>/i,m=>m+head.replace('<link rel="manifest" href="/manifest.webmanifest">',""));
    // Ensure the Telegram SDK is loaded in <head> before the auto-login promise executes.
    const headStart=page.toLowerCase().indexOf("<head");
    const headEnd=page.toLowerCase().indexOf("</head>",headStart);
    const headMarkup=headStart>=0&&headEnd>headStart?page.slice(headStart,headEnd):"";
    if(!headMarkup.includes("telegram-web-app.js")){
      const tgSdk='<script src="https://telegram.org/js/telegram-web-app.js"></script><script>try{const w=window.Telegram&&window.Telegram.WebApp;if(w){w.ready();w.expand();window.MPPSC_IQ_TELEGRAM=true;window.MPPSC_IQ_TG_USER=w.initDataUnsafe&&w.initDataUnsafe.user||null;}}catch(e){console.warn("Telegram WebApp init:",e)}</script>';
      page=page.replace(/<head[^>]*>/i,m=>m+tgSdk);
    }
    const tgAuth='<script>window.__MPPSC_TG_AUTH_PROMISE=(async()=>{const w=window.Telegram&&window.Telegram.WebApp;if(!w)return;if(document.cookie.split(";").some(x=>x.trim()==="mppsc_iq_logout=1"))return;if(!w.initData)throw new Error("Telegram Mini App initData नहीं मिला। Bot के MPPSC Quiz बटन से खोलें।");const me=await fetch("/api/me",{credentials:"same-origin",cache:"no-store"});if(me.ok)return;const r=await fetch("/api/auth/telegram",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"same-origin",cache:"no-store",body:JSON.stringify({initData:w.initData})});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||"Telegram Mini App login failed");return d;})();</script>';
    if(!page.includes("__MPPSC_TG_AUTH_PROMISE"))page=page.replace(/<\/head>/i,tgAuth+"</head>");

    if(!page.includes('navigator.serviceWorker.register("/sw.js")')) page=page.replace(/<\/body>/i,boot+"</body>");
    const loginGate=`<style id="studentLoginGateStyle">
body:not(.iq-authenticated)>:not(#studentLoginGate):not(#adminInsideApp){visibility:hidden!important}
:root{--iq-navy:#102744;--iq-blue:#1f4e7d;--iq-gold:#e7bd62;--iq-bg:#f4f7fb;--iq-ink:#17263d;--iq-muted:#718096}
#studentLoginGate{position:fixed;inset:0;z-index:2147483000;background:var(--iq-bg);display:flex;align-items:center;justify-content:center;padding:18px;font-family:system-ui,"Noto Sans Devanagari",sans-serif;color:var(--iq-ink);overflow:auto}
#studentLoginGate .gatecard{width:100%;max-width:560px;background:#fff;border:1px solid #e4eaf2;border-radius:24px;overflow:hidden;box-shadow:0 18px 55px #142b4818}
#studentLoginGate .hero{background:linear-gradient(145deg,#102744,#24578a);color:#fff;padding:34px 24px 30px;text-align:center}
#studentLoginGate .gatebrand{font-size:32px;font-weight:950;letter-spacing:.4px;color:#fff}
#studentLoginGate .gatebrand span{color:var(--iq-gold)}
#studentLoginGate .brandtag{font-size:10px;letter-spacing:2px;color:#d8e2ef;margin-top:4px}
#studentLoginGate .hero h2{font-size:23px;line-height:1.35;color:#fff;margin:22px 0 6px}
#studentLoginGate .hero p{color:#dce7f4;margin:0;line-height:1.6;font-size:14px}
#studentLoginGate .homebody{padding:24px}
#studentLoginGate .loginchoices{display:grid;grid-template-columns:1fr 1fr;gap:12px}
#studentLoginGate .loginlink{display:flex;align-items:center;justify-content:center;min-height:58px;box-sizing:border-box;text-align:center;text-decoration:none;background:linear-gradient(100deg,#e8c36e,#f1d895);color:#102744;padding:14px 10px;border:0;border-radius:14px;font-weight:900;font-size:15px;box-shadow:0 6px 16px #c49a3d30}
#studentLoginGate .loginlink.admin{background:linear-gradient(135deg,#173b63,#24578a);color:#fff;border:1px solid #6e91b8;box-shadow:0 6px 16px #173b6330}
#studentLoginGate .welcome{font-size:19px;font-weight:900;color:#173452;text-align:center;margin:0 0 16px}
#studentLoginGate .actionbtn{display:flex;align-items:center;justify-content:center;width:100%;min-height:58px;box-sizing:border-box;border:0;border-radius:14px;padding:14px;font-size:16px;font-weight:900;cursor:pointer;text-decoration:none}
#studentLoginGate .revision{background:linear-gradient(100deg,#16845b,#0d6b4d);color:#fff}
#studentLoginGate .adminpanel{background:linear-gradient(135deg,#e8c36e,#f1d895);color:#102744;margin-bottom:10px}
#studentLoginGate .footnote{display:block;text-align:center;color:#8a97a8;font-size:11px;margin:18px 0 0}
#studentHomePanel{display:none}
#adminInsideApp{display:none;position:fixed;inset:0;z-index:2147483600;background:#fff}
#adminInsideApp iframe{width:100%;height:100%;border:0}
#adminInsideApp .closeAdmin{position:absolute;right:12px;top:10px;z-index:3;background:#e4bd55;border:0;border-radius:10px;padding:9px 14px;font-weight:900;box-shadow:0 2px 10px #0003}
@media(max-width:600px){html,body{width:100%;max-width:100%;min-height:100%;overflow-x:hidden}#studentLoginGate{position:fixed;inset:0;width:100vw;height:100vh;height:100dvh;min-height:100dvh;padding:0;display:block;overflow-y:auto;overflow-x:hidden}#studentLoginGate .gatecard{width:100%;max-width:none;min-height:100%;min-height:100dvh;border-radius:0;display:flex;flex-direction:column;justify-content:flex-start;box-sizing:border-box}#studentLoginGate .hero{width:100%;box-sizing:border-box;padding:30px 18px 26px;border-radius:0}#studentLoginGate .homebody{width:100%;box-sizing:border-box;padding:20px 16px 24px}#studentLoginGate .loginchoices{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;width:100%}#studentLoginGate .loginlink{width:100%;min-width:0;min-height:58px;white-space:normal;overflow-wrap:anywhere}#studentLoginGate .footnote{line-height:1.5}}
</style>
<section id="studentLoginGate"><div class="gatecard">
<header class="hero"><div class="gatebrand">MPPSC <span>IQ</span></div><div class="brandtag">MPPSC PRE 2027 PROGRAM</div><h2 id="gateHeading">आपका स्वागत है</h2><p id="gateSubheading">आगे बढ़ने के लिए अपना Login चुनें।</p></header>
<div class="homebody">
<div class="loginchoices" id="loginChoices">
<a class="loginlink" href="/api/auth/telegram/start?mode=student" onclick="try{sessionStorage.removeItem('mppsc_iq_logged_out')}catch(e){}">🎓 Student Login</a>
<a class="loginlink admin" href="/api/auth/telegram/start?mode=admin" onclick="try{sessionStorage.removeItem('mppsc_iq_logged_out')}catch(e){}">🔐 Admin Login</a>
</div>
<section id="studentHomePanel">
<div class="welcome" id="studentWelcome">नमस्ते</div>
<button type="button" class="actionbtn revision" onclick="location.href='/app'">📚 रिवीजन शुरू करें</button>
<button type="button" class="actionbtn adminpanel" id="adminPanelButton" style="display:none" onclick="openAdminPanel()">⚙️ Admin Panel खोलें</button>
<div class="footnote">नियमित अभ्यास • सही विश्लेषण • बेहतर परिणाम</div>
</section>
<small class="footnote" id="gateFootnote">सुरक्षित लॉगिन के बाद ही रिवीजन और Admin Panel उपलब्ध होंगे।</small>
</div></div></section>

<script>(async()=>{try{if(window.__MPPSC_TG_AUTH_PROMISE)await window.__MPPSC_TG_AUTH_PROMISE;const r=await fetch('/api/me',{credentials:'same-origin',cache:'no-store'});if(!r.ok)return;const u=await r.json();if(u.role!=='student'&&u.role!=='admin')return;document.getElementById('loginChoices').style.display='none';document.getElementById('gateHeading').textContent='आपका स्वागत है';document.getElementById('gateSubheading').textContent=u.role==='admin'?'Admin Panel या Revision चुनें।':'आप लॉगिन हो चुके हैं। अब रिवीजन शुरू करें।';document.getElementById('studentHomePanel').style.display='block';document.getElementById('gateFootnote').style.display='none';const n=(u.name||(u.role==='admin'?'Admin':'विद्यार्थी')).trim();document.getElementById('studentWelcome').textContent=u.role==='admin'?'नमस्ते, Admin':'नमस्ते, '+n;if(u.role==='admin')document.getElementById('adminPanelButton').style.display='flex';}catch(e){console.warn('Student dashboard data unavailable',e);}})();</script>`;
    if(!page.includes('id="studentLoginGate"')) page=page.replace(/<body([^>]*)>/i,'<body$1>'+loginGate);
    s.type("html").send(page);
  });
});
app.get("/app",(q,s)=>{const cookies=Object.fromEntries((q.headers.cookie||"").split(";").map(x=>x.trim()).filter(Boolean).map(x=>{const i=x.indexOf("=");return [x.slice(0,i),decodeURIComponent(x.slice(i+1))]}));try{const token=cookies.mppsc_iq_token;if(!token)throw new Error("Login required");require("jsonwebtoken").verify(token,secret,{issuer:"mppsc-iq"});}catch(_e){s.set("Cache-Control","no-store");return s.redirect(302,"/");}s.set("Cache-Control","no-store, no-cache, must-revalidate, proxy-revalidate");s.set("Pragma","no-cache");s.set("Expires","0");s.sendFile(path.join(__dirname,"..","public","index.html"));});
// Serve the Admin Login shell publicly so Telegram Login can start even when\n// the browser has no existing session. Every admin API remains protected by\n// requireAuth + requireAdmin, and the page unlocks only after /api/me confirms admin.\napp.get("/admin.html",(_q,s)=>{\n s.set("Cache-Control","no-store, no-cache, must-revalidate, proxy-revalidate");\n s.sendFile(path.join(__dirname,"..","public","admin.html"));\n});
app.get("/pre2027-revision-quiz.html",(q,s,n)=>{s.set("Cache-Control","no-cache");questionBankRecoveryPromise.then(()=>s.sendFile(path.join(__dirname,"..","public","pre2027-revision-quiz.html"))).catch(n);});
app.use(["/pre2027-revision-quiz.html","/js/pre2027-revision-quiz.js"],(_q,_s,next)=>{questionBankRecoveryPromise.then(()=>next()).catch(next);});
app.use("/vendor/pdfjs",express.static(path.join(__dirname,"..","node_modules","pdfjs-dist","build"),{etag:true,maxAge:"1h"}));
app.use(express.static(path.join(__dirname,"..","public"),{etag:true,lastModified:true,maxAge:"10m",setHeaders(res,filePath){if(/\.html?$/i.test(filePath)){res.setHeader("Cache-Control","no-cache");return;}if(/\.(?:js|css|svg|png|jpe?g|webp|woff2?)$/i.test(filePath))res.setHeader("Cache-Control","public, max-age=600, stale-while-revalidate=3600");}}));app.get("*",(_q,s)=>s.sendFile(path.join(__dirname,"..","public","index.html")));
app.use((e,_q,s,_n)=>{console.error(e);s.status(400).json({error:e.message||"Request failed"});});
async function connectDatabase(){try{await db.init();await membership.ensureSchema(db);dbReady=true;dbLastError="";console.log("Database connected and schema ready");const {error}=await supabase.storage.createBucket(bucket,{public:false,fileSizeLimit:(Number(process.env.MAX_UPLOAD_MB)||20)*1024*1024});if(error&&!String(error.message).toLowerCase().includes("already"))console.warn("Storage bucket setup:",error.message);}catch(e){dbReady=false;dbLastError=e.message||"Database connection failed";console.error("Database unavailable; web server remains online:",dbLastError);}}
const telegramBot=registerTelegramBot(app,db);
app.listen(port,()=>{console.log("MPPSC IQ server listening on "+port);questionBankRecoveryPromise=questionBankRecovery.restoreMissing().catch(e=>{console.warn("Question Bank automatic recovery skipped:",e.message);return {ok:false,error:e.message,restore_performed:false};});telegramBot.configure();});
connectDatabase();
setInterval(()=>{if(!dbReady)connectDatabase();},30000).unref();