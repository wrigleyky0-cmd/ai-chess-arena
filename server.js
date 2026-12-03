import "dotenv/config";
import express from "express";
import OpenAI from "openai";
import { GoogleGenAI } from "@google/genai";
import { Chess } from "chess.js";

const app = express();
app.use(express.json());
app.use(express.static("public"));
const openai = process.env.OPENAI_API_KEY ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : null;
const gemini = process.env.GEMINI_API_KEY ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }) : null;

app.get("/api/status", (_req, res) => res.json({
  openaiConfigured: !!openai, geminiConfigured: !!gemini
}));
function parseJson(raw) {
  const s = String(raw || "").replace(/```json|```/gi, "").trim();
  const a=s.indexOf("{"), b=s.lastIndexOf("}");
  if(a<0||b<=a) throw new Error("Model did not return JSON.");
  return JSON.parse(s.slice(a,b+1));
}
const uciOf = m => m.from + m.to + (m.promotion || "");
async function ask(color, fen, history, correction) {
  const white=color==="white";
  const prompt=`You are playing chess as ${white?"White":"Black"}.
Current complete position FEN: ${fen}
Move history in SAN: ${history.join(" ") || "(start)"}
${correction?`Your previous answer was invalid: ${correction}. Choose another legal move.`:""}
Return ONLY JSON: {"uci":"e2e4","commentary":"One short sentence."}
UCI format only, from-square + to-square + optional promotion q/r/b/n.`;
  if(white){
    if(!gemini) throw new Error("Missing GEMINI_API_KEY in server secrets.");
    const r=await gemini.models.generateContent({model:process.env.GEMINI_MODEL||"gemini-2.5-flash",contents:prompt});
    return parseJson(r.text);
  }
  if(!openai) throw new Error("Missing OPENAI_API_KEY in server secrets.");
  const r=await openai.chat.completions.create({
    model:process.env.OPENAI_MODEL||"gpt-4.1-mini",
    response_format:{type:"json_object"},
    messages:[{role:"system",content:"You are ChatGPT playing Black. Return only JSON."},{role:"user",content:prompt}]
  });
  return parseJson(r.choices[0].message.content);
}
app.post("/api/move",async(req,res)=>{
  const {color,fen,history=[]}=req.body||{};
  if(!["white","black"].includes(color)||typeof fen!=="string"||!Array.isArray(history)) return res.status(400).json({error:"Invalid request."});
  let game; try{game=new Chess(fen);}catch{return res.status(400).json({error:"Invalid FEN."});}
  if(game.isGameOver()) return res.status(409).json({error:"Game is over."});
  if((color==="white"&&game.turn()!=="w")||(color==="black"&&game.turn()!=="b")) return res.status(409).json({error:"Wrong turn."});
  let issue="";
  for(let attempt=1;attempt<=3;attempt++){
    try{
      const answer=await ask(color,fen,history,issue);
      const uci=String(answer.uci||"").trim().toLowerCase();
      if(!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)){issue="Malformed UCI move.";continue;}
      const move=game.moves({verbose:true}).find(m=>uciOf(m)===uci);
      if(!move){issue=`Illegal move ${uci}.`;continue;}
      return res.json({uci,san:move.san,commentary:String(answer.commentary||"").slice(0,400),attempt});
    }catch(e){issue=e.message||"Provider error";if(issue.startsWith("Missing "))return res.status(503).json({error:issue});}
  }
  res.status(502).json({error:`No legal move after three attempts. ${issue}`});
});
app.get("*",(_req,res)=>res.sendFile(process.cwd()+"/public/index.html"));
const port=Number(process.env.PORT||3000);
app.listen(port,"0.0.0.0",()=>console.log(`Arena running on ${port}`));
