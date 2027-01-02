const H = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
in vec2 v; out vec4 o;
const vec3 LUM=vec3(.2627,.6780,.0593);
`;
export const VERT = `#version 300 es
uniform float uFlipY; out vec2 v;
void main(){ vec2 p=vec2(gl_VertexID==1?3.:-1., gl_VertexID==2?3.:-1.); v=p*.5+.5; gl_Position=vec4(p.x,p.y*uFlipY,0,1); }`;

// 切り抜き前の枠 → 元画像の位置。geom.js の mapper と同じ順番・同じ式
const SRC = `
uniform vec2 uImg,uIso; uniform mat3 uGeo; uniform float uDist,uRef; uniform int uRot; uniform bool uFlip,uWarpOn; uniform sampler2D uWarp;
vec2 src(vec2 p,out float inside){
  float L=max(uImg.x,uImg.y); vec3 h=uGeo*vec3((p-.5)*uImg/L,1.); vec2 q=h.xy/max(h.z,.02)*L;
  float R=length(uImg)*.5; float r2=dot(q,q)/(R*R); q*=1.+uDist*(r2-uRef);
  vec2 t=q/uImg+.5;
  if(uFlip) t.x=1.-t.x;
  if(uRot==1) t=vec2(t.y,1.-t.x); else if(uRot==2) t=1.-t; else if(uRot==3) t=vec2(1.-t.y,t.x);
  inside=step(0.,t.x)*step(t.x,1.)*step(0.,t.y)*step(t.y,1.)*step(.03,h.z);
  if(uWarpOn) t=clamp(t+texture(uWarp,t).xy*uIso,0.,1.);
  return t;
}
`;
// 部分補正の範囲。0 線形、1 円、2 明るさだけ、3 ブラシ、4 選択範囲
const SHAPE = `
#define NM 8
uniform highp sampler2DArray uBrush,uArea; uniform int uNM; uniform vec4 uMG[NM],uMH[NM];
float shape(int i,vec2 p,vec2 t){
  vec4 G=uMG[i],K=uMH[i]; float m;
  if(K.x<.5){ vec2 a=G.xy*uImg,d=(G.zw-G.xy)*uImg; float t=clamp(dot(p*uImg-a,d)/max(dot(d,d),1.),0.,1.); m=1.-t*t*(3.-2.*t); }
  else if(K.x<1.5){ float r=length((p-G.xy)/G.zw); m=1.-smoothstep(1.-K.y*.98,1.+.02,r); }
  else if(K.x<2.5) m=1.;
  else if(K.x<3.5) m=texture(uBrush,vec3(p,float(i))).r;
  else m=texture(uArea,vec3(t,float(i))).r;
  return K.z>.5?1.-m:m;
}
`;

// 元画像 → 切り抜き・回転・遠近・ゆがみ・WBを適用したリニア画像
export const GEO = H + SRC + `
uniform sampler2D uSrc; uniform vec4 uCrop,uRect; uniform float uLod; uniform mat3 uWB;
void main(){ float inside; vec2 t=src(uCrop.xy+(uRect.xy+v*uRect.zw)*uCrop.zw,inside); o=vec4(max(uWB*textureLod(uSrc,t,uLod).rgb,vec3(0)),inside); }`;

// 背景ぼかし。範囲の外の画素は混ぜないので、手前の人の色がにじみ出ない
export const DEFOCUS = H + SRC + SHAPE + `
uniform sampler2D uSrc,uTex; uniform vec4 uCrop,uRect; uniform float uLod,uRad,uPer,uMBl[NM]; uniform mat3 uWB;
float amt(vec2 p,vec2 t){ float m=0.; for(int i=0;i<uNM;i++) if(uMBl[i]>0.) m=max(m,uMBl[i]*shape(i,p,t)); return m; }
void main(){
  vec4 A=texture(uTex,v); vec2 p=uCrop.xy+(uRect.xy+v*uRect.zw)*uCrop.zw; float in0; float a=amt(p,src(p,in0)); o=A; if(a<.004||A.a<.5) return;
  float R=a*uRad, lod=max(uLod,log2(max(R*uPer*.17,1.))); vec3 s=vec3(0); float W=0.;
  for(int i=0;i<64;i++){ float r=sqrt((float(i)+.5)/64.)*R, h=float(i)*2.3999632; vec2 q=p+vec2(cos(h),sin(h))*r/uImg; float ins; vec2 t=src(q,ins); float w=ins*smoothstep(a*.6,a*.97,amt(q,t)); s+=w*textureLod(uSrc,t,lod).rgb; W+=w; }
  if(W>.5) o.rgb=mix(A.rgb,max(uWB*(s/W),vec3(0)),smoothstep(0.,.05,a));
}`;

// 平方根空間で輝度と色差を分けて平滑化
export const NOISE = H + `
uniform sampler2D uTex; uniform vec2 uPx; uniform float uL,uC;
vec3 ycc(vec3 c){ c=sqrt(max(c,0.)); return vec3(dot(c,vec3(.3,.5,.2)),c.r-c.g,c.b-c.g); }
void main(){
  vec4 A=texture(uTex,v); vec3 z=ycc(A.rgb); float yl=0.,wl=0.; vec2 cc=vec2(0); float wc=0.;
  float sl=.004+uL*.075, sc=.01+uC*.16;
  for(int j=-3;j<=3;j++) for(int i=-3;i<=3;i++){
    vec2 d=vec2(i,j); float g=exp(-dot(d,d)/7.);
    vec3 n=ycc(texture(uTex,v+d*uPx).rgb); float e=(n.x-z.x)/sl; float w=g*exp(-.5*e*e); yl+=w*n.x; wl+=w;
    vec3 m=ycc(texture(uTex,v+d*2.*uPx).rgb); vec2 h=(m.yz-z.yz)/sc; float k=(m.x-z.x)/.1; w=g*exp(-.5*(dot(h,h)+k*k)); cc+=w*m.yz; wc+=w;
  }
  float y=uL>0.?yl/wl:z.x; vec2 c=uC>0.?cc/wc:z.yz;
  float G=y-.3*c.x-.2*c.y; vec3 r=max(vec3(G+c.x,G,G+c.y),0.); o=vec4(r*r,A.a);
}`;

export const LOGMAP = H + `
uniform sampler2D uTex;
void main(){ vec3 c=texture(uTex,v).rgb; float I=clamp(log2(max(dot(c,LUM),1e-5))+2.474,-8.,6.); o=vec4(I,I*I,min(c.r,min(c.g,c.b)),1); }`;

export const BLUR = H + `
uniform sampler2D uTex; uniform vec2 uStep;
void main(){ vec4 s=vec4(0); float w=0.; for(int i=-10;i<=10;i++){ float x=float(i)*.25; float g=exp(-.5*x*x); s+=g*texture(uTex,v+uStep*float(i)*.25); w+=g; } o=s/w; }`;

export const GUIDE = H + `
uniform sampler2D uBig,uSmall;
void main(){ vec2 m=texture(uBig,v).xy, n=texture(uSmall,v).xy;
  float a=max(m.y-m.x*m.x,0.); a=a/(a+.30); float b=max(n.y-n.x*n.x,0.); b=b/(b+.22);
  o=vec4(a,m.x*(1.-a),b,n.x*(1.-b)); }`;

export const ERODE = H + `
uniform sampler2D uTex; uniform vec2 uPx;
void main(){ float m=1e3; for(int j=-3;j<=3;j++) for(int i=-3;i<=3;i++) m=min(m,texture(uTex,v+vec2(i,j)*uPx*2.).z); o=vec4(m); }`;

// 指定した範囲を縮小して読む(消す計算の入力)
export const COPY = H + `
uniform sampler2D uSrc; uniform vec4 uRect; uniform float uLod;
void main(){ o=textureLod(uSrc,uRect.xy+v*uRect.zw,uLod); }`;

// 消す: 縮小して決めた写し元と色のなじませ量を使い、元の解像度の画素を写す
export const HEAL = H + `
uniform sampler2D uSrc,uOff,uCor; uniform vec4 uBox,uLow; uniform vec2 uSize,uEdge;
void main(){
  vec2 p=uBox.xy+v*uBox.zw, q=(p-uLow.xy)/uLow.zw-.5, f=fract(q); ivec2 i=ivec2(floor(q)), m=textureSize(uOff,0)-1; vec4 s=vec4(0); float d=0.;
  for(int b=0;b<2;b++) for(int a=0;a<2;a++){ ivec2 k=clamp(i+ivec2(a,b),ivec2(0),m); float w=(a==0?1.-f.x:f.x)*(b==0?1.-f.y:f.y); vec4 c=texelFetch(uCor,k,0);
    vec3 t=textureLod(uSrc,clamp(p+texelFetch(uOff,k,0).xy,vec2(.5),uSize-.5)/uSize,0.).rgb; s.rgb+=w*max((t+.015)*exp2(c.rgb)-.015,0.); d+=w*c.a; }
  o=mix(texelFetch(uSrc,ivec2(p),0),vec4(s.rgb,1),1.-smoothstep(uEdge.x,uEdge.y,d));
}`;

export const LOGL = H + `
uniform sampler2D uTex; void main(){ o=vec4(clamp(log2(max(dot(texture(uTex,v).rgb,LUM),1e-5))+2.474,-8.,6.)); }`;

// レイヤーを1枚重ねる。uDst は透明度を掛けた色。uKind 0 画像、1 現像した写真、2 塗りつぶし
export const LAYER = H + SRC + `
// 重ねた写真を周りになじませる補正。大きさの単位は枠の画素
const int NS=48;
uniform sampler2D uCtx,uSeam; uniform bool uFitOn; uniform vec3 uGain; uniform vec4 uTone,uFit,uFoot; uniform vec2 uSoft; uniform float uGrainS; uniform vec2 uPt[NS];
uniform sampler2D uDst,uTex,uMask; uniform vec4 uCrop,uRect,uBox,uC1,uC2; uniform vec2 uTurn,uEdge; uniform vec3 uGrad; uniform float uOp,uScale; uniform int uKind,uBlend; uniform bool uMirror,uMaskOn,uMaskInv;
float lum(vec3 c){ return dot(c,vec3(.3,.59,.11)); }
vec3 clipc(vec3 c){ float l=lum(c),n=min(c.r,min(c.g,c.b)),x=max(c.r,max(c.g,c.b)); if(n<0.) c=l+(c-l)*l/max(l-n,1e-5); if(x>1.) c=l+(c-l)*(1.-l)/max(x-l,1e-5); return c; }
vec3 setl(vec3 c,float l){ return clipc(c+l-lum(c)); }
float satu(vec3 c){ return max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b)); }
vec3 sets(vec3 c,float s){ float n=min(c.r,min(c.g,c.b)),d=satu(c); return d>1e-5?(c-n)*s/d:vec3(0); }
vec3 hard(vec3 b,vec3 s){ return mix(2.*b*s,1.-2.*(1.-b)*(1.-s),step(.5,s)); }
vec3 blend(vec3 b,vec3 s){
  if(uBlend==1) return b*s; if(uBlend==2) return min(b,s); if(uBlend==3) return mix(1.-min(vec3(1),(1.-b)/max(s,1e-4)),vec3(1),step(1.,b)); if(uBlend==4) return b+s-b*s; if(uBlend==5) return max(b,s);
  if(uBlend==6) return mix(min(vec3(1),b/max(1.-s,1e-4)),vec3(0),step(b,vec3(0))); if(uBlend==7) return hard(s,b);
  if(uBlend==8){ vec3 d=mix(((16.*b-12.)*b+4.)*b,sqrt(b),step(.25,b)); return mix(b-(1.-2.*s)*b*(1.-b),b+(2.*s-1.)*(d-b),step(.5,s)); }
  if(uBlend==9) return hard(b,s); if(uBlend==10) return abs(b-s); if(uBlend==11) return setl(sets(s,satu(b)),lum(b)); if(uBlend==12) return setl(sets(b,satu(s)),lum(b)); if(uBlend==13) return setl(s,lum(b)); if(uBlend==14) return setl(b,lum(s));
  return s;
}
float hsh(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float nse(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(hsh(i),hsh(i+vec2(1,0)),f.x),mix(hsh(i+vec2(0,1)),hsh(i+1.),f.x),f.y); }
vec2 loc(vec2 q){ return vec2(uTurn.x*q.x+uTurn.y*q.y,-uTurn.y*q.x+uTurn.x*q.y); }
// レイヤーの中の位置 q の色(乗算済み)。R はならす半径
vec4 tap(vec2 q,float R){ vec2 r=q/uBox.zw+.5; if(r.x<0.||r.y<0.||r.x>1.||r.y>1.) return vec4(0); if(uMirror) r.x=1.-r.x; return textureLod(uTex,r,max(0.,log2(max(R,uScale)*float(textureSize(uTex,0).x)/uBox.z))); }
vec2 spiral(int i,float n){ float t=float(i)*2.39996; return sqrt((float(i)+.5)/n)*vec2(cos(t),sin(t)); }
float cover(vec2 q,float R){ float s=0.; for(int i=0;i<20;i++) s+=tap(q+spiral(i,20.)*R,R*.3).a; return s/20.; }
// 明るさと色を合わせる
vec3 tone(vec3 c){
  vec3 x=pow(pow(clamp(c,0.,1.),vec3(2.2))*uGain,vec3(1./2.2)); x=.45+(x-.45)*uTone.x; x=uTone.y>=0.?uTone.y+x*(1.-uTone.y):(x+uTone.y)/(1.+uTone.y);
  x=mix(vec3(dot(x,vec3(.3,.59,.11))),x,uTone.z); x=max(x,0.); vec3 hi=.86+.14*(1.-exp(-(x-.86)/.14)); float k=smoothstep(1.,1.1,max(uGain.r,max(uGain.g,uGain.b))*uTone.x); return clamp(mix(x,mix(x,hi,step(.86,x)),k),0.,1.);
}
vec3 under(vec2 p){ vec4 c=texture(uCtx,p); return c.a>.02?c.rgb/c.a:vec3(-1); }
void main(){
  if(uKind==3){ // 境目の各点で、下の写真との色の差を測る
    vec2 t=uPt[int(gl_FragCoord.x)], q=t*uBox.zw; vec2 g=uBox.xy+vec2(uTurn.x*q.x-uTurn.y*q.y,uTurn.y*q.x+uTurn.x*q.y); vec3 b=vec3(0),s=vec3(0); float nb=0.,ns=0.;
    for(int i=0;i<16;i++){ vec2 d=spiral(i,16.)*uSoft.x; vec3 u=under((g+d)/uImg); if(u.r>=0.&&all(greaterThan(g+d,vec2(0)))&&all(lessThan(g+d,uImg))){ b+=u; nb++; } vec4 c=tap(q+loc(d),uSoft.x*.4); s+=c.rgb; ns+=c.a; }
    o=nb>0.&&ns>.01?vec4(b/nb-tone(s/ns),1.):vec4(0); return;
  }
  vec2 p=uCrop.xy+(uRect.xy+v*uRect.zw)*uCrop.zw; vec4 D=texture(uDst,v),S; float a,shade=0.;
  if(uKind==1){ S=texture(uTex,v); a=S.a; }
  else if(uKind==2){ vec2 q=(p-.5)*uImg; float k=uGrad.z>.5?length(q)/length(uImg)*2.:dot(q,uGrad.xy)/dot(abs(uGrad.xy),uImg)+.5; S=mix(uC1,uC2,clamp(k,0.,1.)); a=S.a; }
  else { vec2 q=p*uImg-uBox.xy; q=vec2(uTurn.x*q.x+uTurn.y*q.y,-uTurn.y*q.x+uTurn.x*q.y); vec2 r=q/uBox.zw+.5, e=clamp((.5-abs(r-.5))*uBox.zw/uScale+.5,0.,1.); if(uMirror) r.x=1.-r.x; S=texture(uTex,r); a=S.a*e.x*e.y; S.rgb/=max(S.a,1e-4);
    if(uFitOn){
      if(uFit.y>0.){ vec4 b=vec4(0); float R=uFit.y*2.2,n=0.; for(int i=0;i<32;i++){ vec2 k=spiral(i,32.); float w=exp(-dot(k,k)*2.42); b+=tap(q+k*R,R*.22)*w; n+=w; } b/=n; if(b.a>1e-3){ S.rgb=b.rgb/b.a; a=b.a; } else a=0.; }
      if(uFit.x>0.&&a>0.){ // 縁に残った元の背景の色を、内側の色で置き換えて少し削る
        float R=uFit.x,m=0.,n=0.; vec3 c=vec3(0); for(int i=0;i<24;i++){ vec4 k=tap(q+spiral(i,24.)*R*1.6,R*.25); m+=k.a; float w=k.a*k.a*k.a; w*=w; c+=k.rgb/max(k.a,1e-4)*w; n+=w; } m/=24.; if(n>.01) S.rgb=mix(S.rgb,c/n,1.-smoothstep(.72,.98,m)); a*=smoothstep(.42,.72,m);
      }
      S.rgb=tone(S.rgb);
      if(uFit.w>0.){ float n=0.; vec3 c=vec3(0); for(int i=0;i<NS;i++){ vec4 k=texelFetch(uSeam,ivec2(i,0),0); vec2 d=(q-uPt[i]*uBox.zw)/uBox.z; float w=k.a/(dot(d,d)+1e-4); c+=k.rgb*w; n+=w; } if(n>0.) S.rgb+=c/n*uFit.w; a*=mix(1.,smoothstep(.5,.97,cover(q,uSoft.x)),uFit.w); }
      if(uFit.z>0.&&a>0.){ float n=0.; vec3 c=vec3(0); for(int i=0;i<12;i++){ vec3 u=under(p+spiral(i,12.)*uSoft.y*2.2/uImg); if(u.r>=0.){ c+=u; n++; } } if(n>0.){ c/=n; float k=uFit.z*(1.-smoothstep(.45,1.,cover(q,uSoft.y))); S.rgb=mix(S.rgb,max(S.rgb,mix(S.rgb,c,.75)),k)*.6+mix(S.rgb,c,k)*.4; } }
      if(uTone.w>0.){ vec2 g=p*uImg/uGrainS; S.rgb+=(nse(g)+nse(g*1.93+31.)-1.)*uTone.w*2.6/max(1.,uScale/uGrainS); }
      if(uFoot.w>0.&&a<1.){ // 足元の接地の影
        float R=uSoft.y*1.6,w=uFoot.y-uFoot.x,y=(q.y-uFoot.z)/(w*.07+R),x=(q.x-uFoot.x)/w; if(abs(y)<3.&&x>-.4&&x<1.4){ float m=0.; for(int i=0;i<9;i++) for(int j=0;j<3;j++) m+=tap(vec2(q.x+(float(i)-4.)*w*.022,uFoot.z-w*(.015+.03*float(j))),w*.02).a; m/=27.; shade=uFoot.w*m*(.62*exp(-y*y*2.5)+.3*exp(-y*y*.45)); }
      }
    } }
  a*=uOp; shade*=uOp;
  if(uMaskOn){ float ins; vec2 t=src(p,ins); float m=texture(uMask,t).r*ins; if(uMaskInv) m=1.-m; float k=clamp((m-uEdge.x)/(uEdge.y-uEdge.x),0.,1.); a*=k; shade*=k; }
  if(shade>0.) D=vec4(D.rgb*(1.-shade),D.a+shade-D.a*shade);
  if(a<=0.){ o=D; return; }
  vec3 b=D.a>0.?D.rgb/D.a:vec3(0), c=clamp(S.rgb,0.,1.); if(uBlend>0) c=mix(c,clamp(blend(clamp(b,0.,1.),c),0.,1.),D.a);
  o=vec4(D.rgb*(1.-a)+c*a,D.a+a-D.a*a);
}`;
// 重ね終えた結果を出す。uOut 0 透明度を掛けた色(画面)、1 掛けていない色(読み出し)、2 市松模様の上に置く
export const SHOW = H + `
uniform sampler2D uTex; uniform int uOut; uniform float uCell;
void main(){ vec4 c=texture(uTex,v); if(uOut==2){ vec2 g=floor(gl_FragCoord.xy/uCell); o=vec4(c.rgb+mix(.62,.8,mod(g.x+g.y,2.))*(1.-c.a),1); } else o=uOut==1?vec4(c.rgb/max(c.a,1e-4),c.a):c; }`;

export const FINAL = H + SRC + SHAPE + `
uniform sampler2D uLin,uAB,uDark,uTexL,uCurve,uMix;
uniform vec4 uCrop,uRect,uTone; uniform vec2 uPx; uniform mat3 uToSRGB;
uniform float uEV,uHi,uSh,uBl,uTexture,uClarity,uDehaze,uAir,uVib,uSat,uSharp,uSharpR,uVig,uGrain,uGrainS,uHueKeep,uSeed,uDither;
uniform vec3 uGS,uGM,uGH; uniform bool uMono,uClip,uCurveOn; uniform int uShow;
uniform vec4 uMA[NM],uMB[NM]; uniform vec2 uMR[NM];
float L(vec2 p){ return clamp(log2(max(dot(texture(uLin,p).rgb,LUM),1e-5))+2.474,-8.,6.); }
float hash(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y); }
vec3 lab(vec3 c){ vec3 l=mat3(.4122214708,.2119034982,.0883024619,.5363325363,.6806995451,.2817188376,.0514459929,.1073969566,.6299787005)*c; l=sign(l)*pow(abs(l),vec3(1./3.));
  return mat3(.2104542553,1.9779984951,.0259040371,.7936177850,-2.4285922050,.7827717662,-.0040720468,.4505937099,-.8086757660)*l; }
vec3 rgb(vec3 c){ vec3 l=mat3(1,1,1,.3963377774,-.1055613458,-.0894841775,.2158037573,-.0638541728,-1.2914855480)*c; l=l*l*l;
  return mat3(4.0767416621,-1.2684380046,-.0041960863,-3.3077115913,2.6097574011,-.7034186147,.2309699292,-.3413193965,1.7076147010)*l; }
vec3 enc(vec3 c){ return mix(c*12.92,1.055*pow(max(c,1e-6),vec3(1./2.4))-.055,step(.0031308,c)); }
void main(){
  vec4 A=texture(uLin,v); if(A.a<.5){ o=vec4(0); return; }
  vec3 c=A.rgb; vec2 uv=uRect.xy+v*uRect.zw; vec2 p=uCrop.xy+uv*uCrop.zw;
  float I=clamp(log2(max(dot(c,LUM),1e-5))+2.474,-8.,6.); vec4 ab=texture(uAB,uv);
  float B1=ab.x*I+ab.y, B2=ab.z*I+ab.w;
  if(uDehaze>0.){ float t=1.-uDehaze*.8*clamp(texture(uDark,uv).x/uAir,0.,1.); c=max((c-uAir)/max(t,.15)+uAir,c*.12); }
  else if(uDehaze<0.) c=mix(c,vec3(uAir),-uDehaze*.45);
  float ev=0., con=0., hi=uHi, sh=uSh, cl=uClarity, sat=0., show=0.; vec3 g=vec3(0);
  float tb=B1+uEV, ins; vec2 st=uNM>0?src(p,ins):p;
  for(int i=0;i<uNM;i++){
    float m=shape(i,p,st);
    float lv=clamp((tb+6.)/9.,0.,1.); vec2 R=uMR[i];
    if(R.x>.005) m*=smoothstep(R.x-.08,R.x+.08,lv); if(R.y<.995) m*=1.-smoothstep(R.y-.08,R.y+.08,lv);
    if(i==uShow) show=m;
    vec4 a=uMA[i],b=uMB[i]; ev+=m*a.x; con+=m*a.y; hi+=m*a.z; sh+=m*a.w; g+=m*(b.x*vec3(.45,0,-.5)+b.y*vec3(.12,-.3,.12)); sat+=m*b.z; cl+=m*b.w;
  }
  float t=tb+ev, d=uEV+ev;
  d+=hi*smoothstep(-.5,3.2,t)*(hi<0.?2.:1.3);
  d+=sh*(1.-smoothstep(-5.,.5,t))*(sh>0.?2.1:1.5);
  d+=uBl*(1.-smoothstep(-7.,-1.5,t+I-B1))*1.6;
  d+=con*clamp(t,-3.,3.)*.4;
  float mid=exp(-t*t/10.), dl=I-B2; d+=cl*1.1*mid*dl/(1.+.5*abs(dl));
  if(uTexture!=0.){ float x=I-texture(uTexL,v).x; d+=uTexture*.9*x/(1.+abs(x))*smoothstep(-6.5,-3.,t); }
  if(uSharp>0.){ vec2 r=uPx*uSharpR; float s=0.;
    s+=L(v+vec2(r.x,0))+L(v-vec2(r.x,0))+L(v+vec2(0,r.y))+L(v-vec2(0,r.y)); r*=.7071; s+=L(v+r)+L(v-r)+L(v+vec2(r.x,-r.y))+L(v+vec2(-r.x,r.y));
    float x=I-s*.125; x*=smoothstep(.008,.05,abs(x)); d+=clamp(uSharp*x,-.7,.7)*smoothstep(-6.5,-3.,t); }
  if(uVig!=0.){ vec2 q=(uv-.5)*2.; float r=dot(q,q)*.5; d+=uVig*1.9*smoothstep(.12,1.05,r); }
  vec3 x=max(c*exp2(d+g),0.);
  vec3 pw=pow(x,vec3(uTone.x)); vec3 y=pw/(pw+uTone.y)/uTone.z;
  if(uHueKeep>0.){ float hx=max(x.r,max(x.g,x.b)),lx=min(x.r,min(x.g,x.b)),hy=max(y.r,max(y.g,y.b)),ly=min(y.r,min(y.g,y.b));
    if(hx-lx>1e-6) y=mix(y,ly+(x-lx)/(hx-lx)*(hy-ly),uHueKeep); }
  vec3 q=lab(uToSRGB*min(y,1.2));
  float C=length(q.yz), h=C>1e-5?atan(q.z,q.y):0.; vec4 mx=texture(uMix,vec2(h/6.2831853,.5)); float cw=smoothstep(.01,.07,C);
  h+=mx.x*cw; q.x*=1.+mx.z*cw*.5;
  float s=(1.+uSat)*(1.+sat)*(1.+mx.y*cw);
  float skin=exp(-pow((h-.95)/.45,2.)); s*=1.+uVib*(1.-smoothstep(.05,.24,C))*(uVib>0.?1.-.55*skin:1.);
  C*=max(s,0.); if(uMono) C=0.; q.yz=C*vec2(cos(h),sin(h));
  float l=clamp(q.x,0.,1.); float ws=(1.-l)*(1.-l),wh=l*l,wm=4.*l*(1.-l)*.5;
  q.yz+=uGS.xy*ws*smoothstep(0.,.12,l)+uGM.xy*wm+uGH.xy*wh*(1.-smoothstep(.93,1.,l)*.7);
  q.x=clamp(q.x,0.,1.); vec3 f=rgb(q); // 色域外は色相と明るさを保って彩度だけ下げる
  if(min(f.r,min(f.g,f.b))<-.001||max(f.r,max(f.g,f.b))>1.001){ float a=0.,b=1.; for(int i=0;i<8;i++){ float m=(a+b)*.5; f=rgb(vec3(q.x,q.yz*m)); if(min(f.r,min(f.g,f.b))<-.001||max(f.r,max(f.g,f.b))>1.001) b=m; else a=m; } f=rgb(vec3(q.x,q.yz*a)); }
  vec3 e=enc(clamp(f,0.,1.));
  if(uCurveOn){ e=e*(255./256.)+.5/256.; e=vec3(texture(uCurve,vec2(e.r,.5)).r,texture(uCurve,vec2(e.g,.5)).g,texture(uCurve,vec2(e.b,.5)).b); }
  if(uGrain>0.){ vec2 gp=uv*uCrop.zw*uImg/max(uImg.x,uImg.y)*mix(2600.,700.,uGrainS); float n=noise(gp)+.5*noise(gp*2.1+17.)-.75; float le=dot(e,vec3(.3,.6,.1)); e+=n*uGrain*.34*(1.-abs(le*2.-1.)*.75); }
  if(uClip){ if(min(e.r,min(e.g,e.b))>=.996) e=vec3(1.,.15,.15); else if(max(e.r,max(e.g,e.b))<=.004) e=vec3(.15,.35,1.); }
  if(uShow>=0) e=mix(e,vec3(1.,.1,.25),show*.55);
  e+=(hash(gl_FragCoord.xy+uSeed)-.5)*uDither; o=vec4(clamp(e,0.,1.),1);
}`;
