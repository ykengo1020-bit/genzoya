const H = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
in vec2 v; out vec4 o;
const vec3 LUM=vec3(.2627,.6780,.0593);
`;
export const VERT = `#version 300 es
uniform float uFlipY; out vec2 v;
void main(){ vec2 p=vec2(gl_VertexID==1?3.:-1., gl_VertexID==2?3.:-1.); v=p*.5+.5; gl_Position=vec4(p.x,p.y*uFlipY,0,1); }`;

// 元画像 → 切り抜き・回転・ゆがみ・WBを適用したリニア画像
export const GEO = H + `
uniform sampler2D uSrc; uniform vec4 uCrop,uRect; uniform vec2 uImg; uniform float uAng,uDist,uRef,uLod; uniform int uRot; uniform bool uFlip; uniform mat3 uWB;
void main(){
  vec2 p=uCrop.xy+(uRect.xy+v*uRect.zw)*uCrop.zw;
  vec2 q=(p-.5)*uImg; float c=cos(uAng),s=sin(uAng); q=vec2(c*q.x+s*q.y,-s*q.x+c*q.y);
  float R=length(uImg)*.5; float r2=dot(q,q)/(R*R); q*=1.+uDist*(r2-uRef);
  vec2 t=q/uImg+.5;
  if(uFlip) t.x=1.-t.x;
  if(uRot==1) t=vec2(t.y,1.-t.x); else if(uRot==2) t=1.-t; else if(uRot==3) t=vec2(1.-t.y,t.x);
  float inside=step(0.,t.x)*step(t.x,1.)*step(0.,t.y)*step(t.y,1.);
  o=vec4(max(uWB*textureLod(uSrc,t,uLod).rgb,vec3(0)),inside);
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

export const LOGL = H + `
uniform sampler2D uTex; void main(){ o=vec4(clamp(log2(max(dot(texture(uTex,v).rgb,LUM),1e-5))+2.474,-8.,6.)); }`;

export const FINAL = H + `
#define NM 8
uniform sampler2D uLin,uAB,uDark,uTexL,uCurve,uMix;
uniform vec4 uCrop,uRect,uTone; uniform vec2 uPx,uImg; uniform mat3 uToSRGB;
uniform float uEV,uHi,uSh,uBl,uTexture,uClarity,uDehaze,uAir,uVib,uSat,uSharp,uSharpR,uVig,uGrain,uGrainS,uHueKeep,uSeed,uDither;
uniform vec3 uGS,uGM,uGH; uniform bool uMono,uClip,uCurveOn; uniform int uNM,uShow;
uniform vec4 uMG[NM],uMH[NM],uMA[NM],uMB[NM]; uniform vec2 uMR[NM];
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
  float tb=B1+uEV;
  for(int i=0;i<uNM;i++){
    vec4 G=uMG[i],K=uMH[i]; float m;
    if(K.x<.5){ vec2 a=G.xy*uImg,d=(G.zw-G.xy)*uImg; float t=clamp(dot(p*uImg-a,d)/max(dot(d,d),1.),0.,1.); m=1.-t*t*(3.-2.*t); }
    else if(K.x<1.5){ float r=length((p-G.xy)/G.zw); m=1.-smoothstep(1.-K.y*.98,1.+.02,r); }
    else m=1.;
    if(K.z>.5) m=1.-m;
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
