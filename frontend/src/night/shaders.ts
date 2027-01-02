/* The shaders of the approved prototype; do not tune them without tuning the look. One scene: a small aurora picture, the ground and covers, a
   quarter-size copy for blur, then the glass on top. */
import { SUPER } from "./shape"

/* a cover's corner: the nominal radius times the reach is where its curve begins */
const CORNER = `float corner(vec2 q,float r){ if(q.x<=0.||q.y<=0.) return max(q.x,q.y)-r; vec2 c=pow(q,vec2(${SUPER.power})); return pow(c.x+c.y,1./${SUPER.power})-r; }`
export const NOISE = `
uniform sampler2D uNoise;
float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*f*(f*(f*6.-15.)+10.);return textureLod(uNoise,(i+f+.5)/256.,0.).r;}
`
export const LIGHT = `
uniform float uT,uAmb,uAur,uTorch,uBass,uLoud,uRing,uR;
uniform vec3 uPulse; uniform vec2 uCur,uRingP,uKeyP[2]; uniform vec3 uKeyC[2],uPal[5],uHor; uniform float uKeyI[2];
// without an index that differs from pixel to pixel: a phone's driver took a wrong color wherever two neighbors had two
vec3 pal(float u){ u=fract(u)*5.; vec3 c=mix(uPal[0],uPal[1],smoothstep(.15,.85,u)); c=mix(c,uPal[2],smoothstep(1.15,1.85,u));
  c=mix(c,uPal[3],smoothstep(2.15,2.85,u)); c=mix(c,uPal[4],smoothstep(3.15,3.85,u)); return mix(c,uPal[0],smoothstep(4.15,4.85,u)); }
vec3 keyLight(vec2 w){ vec3 L=vec3(0);
  for(int k=0;k<2;k++){vec2 d=w-uKeyP[k];float q=dot(d,d)/(uR*uR);L+=uKeyC[k]*uKeyI[k]*(1./(1.+q*2.2)*exp(-q*.10));}
  return L; }
float ringAt(vec2 w){ if(uRing<0.) return 0.; float d=length(w-uRingP),r=uRing*1700.; float q=(d-r)/((90.+uRing*120.)*uPulse.y); return uPulse.x*exp(-q*q)*exp(-uRing*uPulse.z); }
vec3 aurLight(vec2 w){ float a=smoothstep(.40,.85,ns(w*vec2(.0013,.0026)+vec2(uT*.03,-uT*.02))); return pal(.1+.9*ns(w*vec2(.0009,.0016)+vec2(9.+uT*.012,3.)))*a*(.30+uLoud*.9); }
`
const CAM = `
uniform vec2 uRes; uniform vec3 uC,uView; uniform float uTh,uF; uniform vec2 uO; // uView: this world made smaller and moved, in px
vec4 project(vec3 P){ vec3 q=P-uC; float s=sin(uTh),c=cos(uTh);
  float yc=q.y*c+q.z*s, zc=q.y*s-q.z*c; const float n=30.,f=16000.;
  return vec4((q.x*uF*uView.x+uView.y*zc)*2./uRes.x, (yc*uF*uView.x+uView.z*zc)*2./uRes.y, (zc*(f+n)-2.*f*n)/(f-n), zc); }
`
/* What the auroras share: each is a picture of the sky alone, mixed with the one before it. */
const SKY = `#version 300 es
precision highp float; out vec4 o; uniform vec2 uSize; uniform float uAsp,uTick,uKeep; uniform sampler2D uEnv,uPrev;
${NOISE}${LIGHT}
// ns() blended in full precision: a texture unit blends in 1/256 steps, which cut teeth into the edge of a ribbon
float nt(ivec2 i){return texelFetch(uNoise,i&255,0).r;}
float nf(vec2 p){vec2 b=floor(p),f=p-b;ivec2 i=ivec2(b);f=f*f*f*(f*(f*6.-15.)+10.);
  return mix(mix(nt(i),nt(i+ivec2(1,0)),f.x),mix(nt(i+ivec2(0,1)),nt(i+1),f.x),f.y);}`
const VIEW = `
void main(){
  vec2 uv=gl_FragCoord.xy/uSize; float row=uv.y; uv.y*=row; vec3 r=vec3((uv.x*2.-1.)*uAsp*.62,uv.y*.56+.035,1.);
  float jit=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715)))+uTick*.61803399);
  vec3 sum=vec3(0);`
const BLEND = `
  o=vec4(mix(sum,texelFetch(uPrev,ivec2(gl_FragCoord.xy),0).rgb,uKeep),1.); }`
/* The aurora seen from the ground: walk up each line of sight and add the winding ribbons it crosses. */
const FS_AUR = `${SKY}${VIEW} const float N=16.;
  vec2 mid=r.xz/r.y*1.15*.34; vec2 wp=vec2(nf(mid*.62+vec2(uT*.016,3.)),nf(mid*.62+vec2(17.,-uT*.013)))-.5;
  float hue=ns(mid*.36+vec2(uT*.010,31.))*1.1+uv.x*.85; float patchy=smoothstep(.20,.60,ns(mid*.45+vec2(40.-uT*.008,uT*.006)));
  float e=texture(uEnv,vec2(uv.x,.5)).r, k=.34/r.y; // k: how far the ground plane moves per unit of view
  float foot=length(vec2(k*length(r.xz)/r.y*.56*2.*row/uSize.y, k*uAsp*1.24/uSize.x))+k*length(r.xz)*.52/N*.42;
  vec3 low=pal(hue),high=pal(hue+.30);
  for(float i=0.;i<N;i++){ float s=(i+jit)/N,h=1.+s*.52,t=h/r.y; vec2 q=r.xz*t*.34+wp*2.1+vec2(uT*.009,uT*.012);
    float a=nf(q)*.5+nf(mat2(.80,.60,-.60,.80)*q*1.17+vec2(5.2,1.3+uT*.016))*.5-.5; float w=1.+t*.10,w2=sqrt(w*w+foot*foot*900.);
    float rib=exp(-a*a*2100./(w2*w2))*w/w2+.045*exp(-a*a*95.); float ray=mix(1.,.66+.68*ns(q*6.+vec2(uT*.04,0.)),exp(-foot*foot*260.));
    float prof=smoothstep(0.,.07,s)*(.25+.75*exp(-s*5.))*(1.-s);
    sum+=mix(low,high,smoothstep(.05,.7,s))*(rib*ray*prof*exp(-t*.060)); }
  sum*=(.22+.78*patchy)*(.60+.75*e)*14.5/N; sum*=min(1.,.40+dot(sum,vec3(.5))*2.6);${BLEND}`
/* The same ribbons with a richer cloth: the field they lie in is bent a second time and more closely, the light climbs
   twice as high from a bright hem, and lies in pleats where a sheet is broad. */
const FS_SILK = `${SKY}${VIEW} const float N=18.;
  vec2 over=r.xz/r.y*.37, mid=over*1.15; // where this pixel looks through the sky, at its hem and a little above
  vec2 bend=vec2(nf(mid*.62+vec2(uT*.016,3.)),nf(mid*.62+vec2(17.,-uT*.013)))-.5;
  vec2 fold=vec2(nf(mid*1.55+vec2(7.-uT*.020,uT*.011)),nf(mid*1.55+vec2(uT*.017,23.)))-.5;
  vec2 moved=bend*2.4+fold*.8+vec2(uT*.009,uT*.012);
  float hue=ns(mid*.36+vec2(uT*.010,31.))*1.1+uv.x*.85, here=smoothstep(.12,.55,ns(mid*.45+vec2(40.-uT*.008,uT*.006)));
  float e=texture(uEnv,vec2(uv.x,.5)).r;
  // how much of the sky one pixel sees: toward the horizon the ribbons melt into a glow, and their fine cloth is left out
  float foot=length(vec2(length(over)/r.y*1.12*row/uSize.y,uAsp*.4588/r.y/uSize.x))+length(over)/N*.42, near=exp(-foot*foot*260.);
  vec3 hem=pal(hue),low=pal(hue+.22),high=pal(hue+.46);
  for(float i=0.;i<N;i++){ float s=(i+jit)/N,t=(1.+s)/r.y; vec2 q=over*(1.+s)+moved; // s: from the hem up
    float a=nf(q)*.5+nf(mat2(.80,.60,-.60,.80)*q*1.17+vec2(5.2,1.3+uT*.016))*.5-.5+(nf(q*2.2+vec2(uT*.021,9.))-.5)*.10*near;
    float w=1.+t*.16,w2=sqrt(w*w+foot*foot*3500.), ribbon=exp(-a*a*3000./(w2*w2))*w/w2+.045*exp(-a*a*95.);
    float rays=mix(1.,.42+1.16*ns(q*12.+vec2(uT*.05,0.)),near*smoothstep(.02,.24,s));
    float pleats=mix(1.,.15+1.7*smoothstep(.15,.85,ns(q*5.+vec2(9.+uT*.018,4.))),near*mix(.9,1.,smoothstep(0.,.2,s)));
    float climb=smoothstep(0.,.05,s)*(1.05*exp(-s*11.)+.74*exp(-s*2.))*(1.-s);
    vec3 c=mix(mix(hem,low,smoothstep(.04,.34,s)),high,smoothstep(.30,.92,s));
    sum+=c*(ribbon*rays*pleats*climb*exp(-t*.095)); }
  sum*=(.34+.72*here)*(.60+.75*e)*24./N; sum*=min(1.,.40+dot(sum,vec3(.5))*2.6);
  sum/=1.+dot(sum,vec3(.2126,.7152,.0722))*.5; // a sheet right overhead stays a color, not white${BLEND}`
/* As it is seen from the ground in the north: two sheets that hang upright, run off at an angle and fold back on
   themselves. Each is a line over the ground, walked in steps; a step lights the columns of pixels it stands in, the more
   the closer to edge on it is seen. */
const FS_CURTAIN = `${SKY}
// where a sheet hangs over the ground: x to the side, y away. k: where it begins, which way it runs, its own place in time
vec2 hangs(float s,vec4 k){ float fold=s*1.65-uT*.045+k.w; vec2 along=vec2(k.z*.80,.60);
  float side=1.3*(.75+.45*sin(s*.41+uT*.017+k.w*2.))*sin(fold)+.7*sin(s*.33-uT*.011+k.w);
  return k.xy+along*(s-.42*sin(2.*fold))+vec2(-along.y,along.x)*side*k.z; }
float soft(float q){ q=clamp(q*.5+.5,0.,1.); return q*q*(3.-2.*q); }
vec3 curtain(vec2 d,float jit,float e,vec4 k,float hue){ vec3 sum=vec3(0); const float N=48.,L=15.;
  float s0=0.,y0=max(hangs(0.,k).y,.3),x0=hangs(0.,k).x/y0;
  for(float i=0.;i<N;i++){ float s1=L*pow((i+.2+jit)/N,1.6); vec2 p=hangs(s1,k); float y1=max(p.y,.3),x1=p.x/y1,edge=.014*(1.+1.6/y1);
    if(d.x>min(x0,x1)-edge&&d.x<max(x0,x1)+edge){
      float run=x1-x0; run=abs(run)>1e-4?run:1e-4; float part=abs(soft((x1-d.x)/edge)-soft((x0-d.x)/edge))/abs(run);
      float s=mix(s0,s1,clamp((d.x-x0)/run,0.,1.)),y=max(hangs(s,k).y,.3),deep=part*(s1-s0)/y; deep/=1.+deep*.5; // how much light stands behind this pixel
      float broad=ns(vec2(s*1.7+k.w,uT*.03)),fine=mix(.5,ns(vec2(s*9.+k.w,uT*.09)),smoothstep(2.6,.5,deep));
      float up=d.y*y/.92-1.+.16*(ns(vec2(s*.9+k.w*3.,uT*.02))-.5),tall=mix(.16,.80,broad*broad)*(.7+.6*e)*mix(.75,1.25,fine);
      float steep=abs(y1-y0)/y*.75*(1.-smoothstep(.5,2.5,abs(run)/edge)); // edge on, one step reaches over many heights
      float light=smoothstep(-.05-steep,.10+steep,up)*(.6*exp(-max(up,0.)/(tall*.40))+.4*exp(-max(up,0.)/(tall*1.15)));
      float here=smoothstep(.18,.60,ns(vec2(s*.36+k.w*3.,uT*.014+k.w)))*smoothstep(L,L*.75,s);
      sum+=mix(pal(hue+s*.05),pal(hue+s*.05+.26),smoothstep(.05,1.2,up/(tall*2.)))*(light*here*deep*mix(.45,1.15,broad)*mix(.65,1.2,fine)*exp(-y*.03)); }
    s0=s1; x0=x1; y0=y1; }
  return sum; }${VIEW} vec2 d=r.xy; d.x*=1.+d.y*.45; float e=texture(uEnv,vec2(uv.x,.5)).r,hue=uT*.004; // the rays lean together overhead
  sum+=curtain(d,jit,e,vec4(-3.2,1.5,1.,0.),hue+.1)+curtain(d,jit,e,vec4(5.6,3.2,-1.,23.),hue+.55)*.8;
  sum+=mix(pal(hue+uv.x*.5+.2),pal(hue+uv.x*.5+.5),smoothstep(0.,.3,d.y))*.07*exp(-d.y*9.)*(.6+.8*ns(vec2(d.x*1.6+uT*.02,uT*.03))); // what is beyond the horizon
  sum*=(.60+.75*e)*4.; sum/=1.+dot(sum,vec3(.2126,.7152,.0722))*.5;${BLEND}`
export const AURORAS = { ribbons: FS_AUR, silk: FS_SILK, curtains: FS_CURTAIN }
export type Aurora = keyof typeof AURORAS
/* The light at the horizon (p.y: how far from it, in the sky's own measure), and what still water below it holds of the
   sky: drawn out toward the viewer, and weaker the steeper one looks at it. */
const WATER = `
vec3 rim(vec2 p){ return uHor*.32*exp(-p.y*9.)+(uHor*.35+sky(vec2(p.x,.10),5.)*uAur*1.5)*exp(-p.y*40.); }
vec3 water(vec2 p){ float far=1./(p.y+.035); p.x+=(ns(vec2(p.x*far*2.6,far*9.-uT*.35))-.5)*.010; vec3 c=vec3(0);
  for(int i=0;i<4;i++) c+=sky(vec2(p.x,p.y*(.72+.19*float(i))),1.6); return c*.25*(.18+.66*exp(-p.y*5.5)); }`
/* The same picture with less light, for words to stand on: only its very brightest parts give way further */
const HELD = `
vec3 held(vec3 c){ c*=.5; float l=dot(c,vec3(.2126,.7152,.0722))/.06; return c/sqrt(1.+l*l); }`
export const FS_BACK = `#version 300 es
precision highp float; out vec4 o; uniform sampler2D uSky; uniform float uStars,uPage,uCap,uPageGround,uSkyLod,uClear; uniform vec2 uHor2;
vec3 sky(vec2 p,float l){return textureLod(uSky,vec2(p.x,sqrt(clamp(p.y,0.,1.))),l+uSkyLod).rgb;}
/* bicubic (four bilinear taps): the sky is a third of the window and is enlarged here */
vec3 cubic(vec2 uv){ vec2 n=vec2(textureSize(uSky,0)),p=uv*n-.5,i=floor(p),f=p-i,g=1.-f;
  vec2 w0=g*g*g/6.,w1=(3.*f*f*f-6.*f*f+4.)/6.,w3=f*f*f/6.,s0=w0+w1,s1=1.-s0;
  vec2 a=(i-.5+w1/s0)/n,b=(i+1.5+w3/s1)/n;
  return mix(mix(textureLod(uSky,b,0.).rgb,textureLod(uSky,vec2(a.x,b.y),0.).rgb,s0.x),mix(textureLod(uSky,vec2(b.x,a.y),0.).rgb,textureLod(uSky,a,0.).rgb,s0.x),s0.y); }
/* sharp high up, softer toward the horizon; l is the blur level of a 480 px wide sky */
vec3 skyAbove(vec2 p,float l){vec2 uv=vec2(p.x,sqrt(clamp(p.y,0.,1.)));float m=l*(1.+uSkyLod/3.);
  vec3 c=m<1.?cubic(uv):vec3(0); return m<=0.?c:mix(textureLod(uSky,uv,m).rgb,c,max(1.-m,0.));}
${NOISE}${LIGHT}${CAM}${WATER}
float h2(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
/* The clear sky, for when the aurora goes on behind lists: night, aurora, and still water that holds it. The last step
   holds it down for words to stand on. */
vec3 around(){ float x=gl_FragCoord.x/uRes.x,v=(gl_FragCoord.y-uHor2.x)/uRes.y/uHor2.y; vec3 c;
  if(v<0.) c=vec3(.0034,.0044,.0086)+rim(vec2(x,-v))+water(vec2(x,-v))*uAur;
  else { c=mix(vec3(.0060,.0075,.0135),vec3(.0020,.0026,.0058),smoothstep(0.,.9,v))+rim(vec2(x,v))+skyAbove(vec2(x,v),3.2*(1.-smoothstep(0.,.13,v)))*uAur;
    vec2 g=vec2(x*2.-1.,v*uHor2.y/.62)*vec2(150.,66.),id=floor(g); float k=h2(id+3.1);
    if(k>.986){vec2 off=vec2(h2(id+7.),h2(id+9.))-.5; c+=smoothstep(.15,.0,length(fract(g)-.5-off*.6))*(k-.986)*24.*smoothstep(.06,.3,v)*uStars;} }
  return c; }
/* its alpha says how much of a wall's cover a pixel is: here nothing */
void main(){ if(uClear>0.){ o=vec4(around(),0); return; }
  vec2 px=(gl_FragCoord.xy-uRes*.5-uView.yz)/uView.x; float s=sin(uTh),c=cos(uTh);
  vec3 d=vec3(px.x, px.y*c+uF*s, px.y*s-uF*c); float up=(px.y-uF*c/s)/uRes.y; vec3 col;
  // uHor2 is the horizon's height in px and the height of the sky above it in windows.
  float x=gl_FragCoord.x/uRes.x, vf=(gl_FragCoord.y-uHor2.x)/uRes.y/uHor2.y, h0=smoothstep(0.,.08,vf);
  vec3 S=vf>0.?skyAbove(vec2(x,vf+.02*(1.-h0)),3.*(1.-h0))*(uAur*mix(.62,1.,h0)):vec3(0.);
  if(d.z>0.){ float v=up/.62;
    col=mix(vec3(.0060,.0075,.0135),vec3(.0020,.0026,.0058),smoothstep(0.,.9,v))+uHor*exp(-v*6.5)+S;
    vec2 g=vec2(px.x/uRes.x*2.,v)*vec2(150.,66.); vec2 id=floor(g); float k=h2(id+3.1);
    if(k>.986){vec2 off=vec2(h2(id+7.),h2(id+9.))-.5; col+=smoothstep(.15,.0,length(fract(g)-.5-off*.6))*(k-.986)*24.*smoothstep(.06,.3,v)*uStars;}
  } else { float t=-uC.z/min(d.z,-1e-3); vec2 w=uC.xy+d.xy*t; w=vec2(w.x+uO.x,uO.y-w.y);
    float fog=exp(-max(t*uF-1000.,0.)/1700.); col=vec3(.0024,.0028,.0042)+(uRing<0.?0.:ringAt(w)*.10)*uKeyC[1];
    col=mix(col,vec3(.0060,.0075,.0135)+uHor+(vf<0.?sky(vec2(x,-up/.62+.02),3.)*uAur*.62:vec3(0.)),1.-fog);
    // between the covers the ground of a page is still water: the sky again, upside down, soft and dim
    float side=uPageGround;
    if(side>.001&&vf<0.){ vec3 M=skyAbove(vec2(x,-vf*uHor2.y/1.15),2.2)*uPage; float ml=dot(M,vec3(.2126,.7152,.0722)); M*=uCap/(uCap+ml)*(.62+.9*exp(vf*uHor2.y*4.)); col=mix(col,vec3(.0050,.0062,.0110)+M,side*smoothstep(0.,.10,-vf*uHor2.y)); }
    col+=S;
  }
  o=vec4(col,0); }`
export const VS_FULL = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}`
/** One layer of pictures, dot by dot. */
export const FS_LAYER = `#version 300 es
precision highp float; precision highp sampler2DArray; uniform sampler2DArray uArr; uniform float uLayer; out vec4 o;
void main(){o=texelFetch(uArr,ivec3(gl_FragCoord.xy,int(uLayer+.5)),0);}`
export const VS_TILE = `#version 300 es
precision highp float; layout(location=0) in vec4 aBox; layout(location=1) in vec4 aEx; // x,y,size,lift | vis,layer,glow,seed
${NOISE}${LIGHT}${CAM}
uniform vec2 uCopy,uTilt,uRoll; uniform float uBeat; /* uRoll: how far the floor has rolled and how deep it is, or 0 for the wall */ out vec2 vP,vW,vUV; out vec3 vA; out float vHalf,vZ; flat out vec4 vEx;
void main(){
  vec2 k=vec2(gl_VertexID&1,gl_VertexID>>1)-.5; float sz=aBox.z; vec2 c=aBox.xy+sz*.5+uCopy;
  if(uRoll.y>0.) c.y=uCopy.y-mod(aBox.y-uRoll.x,uRoll.y);
  float near=exp(-dot(c-uKeyP[1],c-uKeyP[1])/(uR*uR*2.));
  float z=aBox.w*46.+ringAt(c)*70.+near*uBeat*14.*(.4+.6*aEx.w);
  float sc=mix(.7,1.,aEx.x); vec2 l=k*(sz*sc+3.); z+=dot(k,uTilt)*max(aBox.w,0.)*44.;
  vec2 w=c+l; gl_Position=project(vec3(w.x-uO.x,uO.y-w.y,z));
  vA=aurLight(w)*uAur*.8+uAmb; vP=l;vHalf=sz*sc*.5;vW=w;vUV=l/(sz*sc)+.5;vEx=aEx;vZ=gl_Position.w; }`
export const FS_TILE = `#version 300 es
precision highp float; precision highp sampler2DArray; out vec4 o; uniform sampler2DArray uArr,uSharp; uniform sampler2D uSky; uniform float uFade,uFog,uMir,uRim,uDpr,uHead,uSkyLod,uSheer; uniform vec2 uRes; vec3 sky(vec2 p,float l){return textureLod(uSky,vec2(p.x,sqrt(clamp(p.y,0.,1.))),l+uSkyLod).rgb;}
in vec2 vP,vW,vUV; in vec3 vA; in float vHalf,vZ; flat in vec4 vEx;
${NOISE}${LIGHT}${CORNER}${WATER}
void main(){
  float r=min(13.4,vHalf*.204)*${SUPER.reach}; vec2 q=abs(vP)-vHalf+r; float d=corner(q,r);
  float a=clamp(.5-d/max(fwidth(d),.001),0.,1.)*vEx.x*uFade; vec2 at=gl_FragCoord.xy/uDpr;
  // the ground lies down below the horizon; the wall passes out of sight under the header, and the sky stays
  a*=uFog<9e4?(1.-smoothstep(-.02,.20,(at.y-uRim)/uRes.y/.62)):smoothstep(uHead-18.,uHead+16.,uRes.y-at.y); if(a<.004) discard;
  vec2 uv=clamp(vUV,0.,1.),dx=dFdx(vUV),dy=dFdy(vUV); vec3 t=(vEx.y<0.?textureGrad(uSharp,vec3(uv,-vEx.y-1.),dx,dy):textureGrad(uArr,vec3(uv,vEx.y),dx,dy)).rgb; t*=t; vec3 L=vA+keyLight(vW);
  if(uRing>=0.) L+=ringAt(vW)*(uKeyC[1]*1.1+.25);
  if(uTorch>.01){ vec2 dc=vW-uCur; L+=uTorch*exp(-dot(dc,dc)/42000.)*.6; }
  L=mix(L,vec3(1.04),vEx.z); vec3 col=t*L;
  if(uFog<9e4){ float fog=exp(-max(vZ-1000.,0.)/uFog); vec2 sf=gl_FragCoord.xy/uDpr,sv=vec2(sf.x/uRes.x,(uMir-sf.y)/uRes.y/.62);
    if(uSheer>.5){ float m=max(sv.y,0.); vec3 w=water(vec2(sv.x,m))*uAur; col=mix(vec3(.0034,.0044,.0086)+rim(vec2(sv.x,m))+w,col+w*(.30+3.*t),exp(-max(vZ-1000.,0.)/uFog)); }
    else { col+=sky(sv+vec2(0.,.05),3.5)*uAur*(.05+.30*exp(-sv.y*4.))*(.5+t); col=mix(vec3(.0060,.0075,.0135)+uHor+sky(sv+vec2(0.,.02),3.)*uAur*.62,col,fog); } }
  else { float e=smoothstep(-2.6,-.4,d); vec2 g=q.x>q.y?vec2(sign(vP.x),0.):vec2(0.,sign(vP.y)); col+=e*(max(dot(g,normalize(uKeyP[1]-vW+.01)),0.)*keyLight(vW)*.32+max(-g.y,0.)*.012+vEx.z*uKeyC[1]*.20); }
  o=vec4(col*a,a); }`
export const VS_SPR = `#version 300 es
precision highp float; uniform vec2 uRes; uniform vec4 uBox; uniform float uM; out vec2 vL; // cx,cy,size,flip
void main(){vec2 k=vec2(gl_VertexID&1,gl_VertexID>>1)-.5; vL=k*(uBox.z+uM*2.); vec2 p=uBox.xy+vL*vec2(1.,uBox.w);
 gl_Position=vec4(p.x/uRes.x*2.-1.,1.-p.y/uRes.y*2.,0,1);}`
export const FS_SPR = `#version 300 es
precision highp float; precision highp sampler2DArray; out vec4 o; uniform sampler2DArray uHi; uniform float uLayer,uA,uL,uRefl,uGlow,uM,uWide; uniform vec4 uBox; uniform vec3 uTint; in vec2 vL;
${CORNER}
void main(){ float s=uBox.z,r=s*.065*${SUPER.reach}; vec2 q=abs(vL)-s*.5+r; float d=corner(q,r); vec2 uv=clamp(vL/s+.5,0.,1.);
  float a=clamp(.5-d,0.,1.); vec3 t=textureLod(uHi,vec3(uv,uLayer),uRefl>0.?3.:max(log2(440./s),0.)).rgb; t*=t*uL;
  if(uRefl>0.){ a*=uRefl*pow(clamp(uv.y*1.05-.35,0.,1.),2.6)*smoothstep(0.,.18,min(uv.x,1.-uv.x)); o=vec4(t,1)*a*uA; return; }
  t+=smoothstep(-1.6,-.2,d)*max(-vL.y/s+.1,0.)*.10*uL;
  float h=max(d,0.),en=pow(max(1.-h/(uM-2.),0.),2.); vec3 halo=uTint*uGlow*(exp(-h/(46.*uWide))*.055+exp(-h/(12.*uWide))*.022)*en; float sh=exp(-h/(26.*uWide))*.5*en;
  o=vec4(mix(halo,t,a),mix(sh,1.,a))*uA; } `
/* A quarter of the size straight from the picture: enough for the glow and for what is seen through glass. */
export const FS_QUARTER = `#version 300 es
precision highp float; out vec4 o; uniform sampler2D uS; uniform vec2 uSize; void main(){ vec2 p=gl_FragCoord.xy/uSize,d=.25/uSize; vec3 c=vec3(0);
  for(int i=0;i<4;i++) c+=min(textureLod(uS,p+d*vec2(i&1,i>>1)*2.-d,0.).rgb,vec3(6.)); o=vec4(c*.25,1);}`
const SOFT = `
uniform sampler2D uH; uniform float uStart,uWide; uniform vec2 uRes; vec3 S(vec2 p,float l){return textureLod(uH,vec2(p.x,uRes.y-p.y)/uRes,l-uStart).rgb;}
vec3 soft(vec2 p,float l){float e=exp2(l+1.)*.62*uWide;vec3 s=S(p,l)*4.;for(int i=0;i<4;i++){float a=float(i)*1.5708+.4;vec2 d=vec2(cos(a),sin(a))*e;s+=S(p+d,l)*2.+S(p+d.yx*vec2(1.5,-1.5),l);}return s/16.;}
`
export const FS_BLOOM = `#version 300 es
precision highp float; out vec4 o; uniform vec2 uSize; uniform float uThr; ${SOFT}
void main(){vec2 p=vec2(gl_FragCoord.x,uSize.y-gl_FragCoord.y)/uSize*uRes; vec3 w=soft(p,4.6); o=vec4(max(soft(p,2.6)-uThr,0.)*.24+max(w-uThr*.8,0.)*.32,dot(w,vec3(.33)));}`
/* Under a page's covers their ground goes on to the bottom of the window. Where words stand it is dim: the pictures on it
   fade with every step toward the viewer. Nothing of what stands above is mirrored there: a cover made soft and drawn out
   over a whole list is a smudge in its middle. uShore: where the change begins and
   where it is done, and how much of a page there is. The covers of a wall stand before it and keep their light. */
export const FS_COMP = `#version 300 es
precision highp float; out vec4 o; uniform sampler2D uS,uB; uniform float uBloom,uK; uniform vec3 uShore,uLand; uniform vec4 uList; uniform vec2 uWater,uRes; ${HELD}
vec3 tone(vec3 c){c=c/(1.+max(c-.72,0.)*.85);return pow(max(c,0.),vec3(1./2.2));}
void main(){ vec2 uv=gl_FragCoord.xy/uRes; float y=uRes.y-gl_FragCoord.y; vec4 s=textureLod(uS,uv,0.); vec3 c=s.rgb; float bare=1.-s.a;
  c+=textureLod(uB,uv,0.).rgb*uBloom; c*=1.-bare*.50*smoothstep(uRes.y*.66,uRes.y*.88,y);
  float on=bare*uShore.z*smoothstep(uShore.x,uShore.y,y);
  if(on>.001){ float t=clamp((y-uShore.y)/(uRes.y-uShore.y),0.,1.); vec3 g=uLand+c*(.10+.32*exp(-t*3.2));
    float l=dot(g,vec3(.2126,.7152,.0722)); const float cap=.0155; c=mix(c,g*cap/(cap+max(l-cap*.45,0.)),on); }
  // with the sky all around, behind a list and the side bar the whole picture is a little darker, and never lighter than words can stand on
  float list=bare*uList.z*max(smoothstep(uList.x,uList.y,y),1.-smoothstep(uList.w-30.*uK,uList.w+230.*uK,gl_FragCoord.x));
  // the covers on the ground are pictures under words: quieter than the sky's soft light
  if(list>.001) c=mix(c,held(c*mix(.72,.95,uWater.y*smoothstep(uWater.x+20.*uK,uWater.x+190.*uK,y)*(1.-smoothstep(uRes.y-120.*uK,uRes.y-70.*uK,y)))),list);
  c=tone(c); c+=(fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*43758.5453)-.5)/220.; o=vec4(c,1);} `
/* Glass: a pane as thick as its edge is round. The edge is a lens: it bends the picture under it as real glass does,
   and is as sharp as that picture. The middle is flat and a little frosted, for words. Light runs along the rim: white from
   above and back from below, and in between whatever shines beside the pane. */
export const VS_GL = `#version 300 es
precision highp float; uniform vec2 uRes; uniform vec4 uG; uniform float uK; out vec2 vP;
void main(){vec2 k=vec2(gl_VertexID&1,gl_VertexID>>1); vP=uG.xy-72.*uK+k*(uG.zw+144.*uK); gl_Position=vec4(vP.x/uRes.x*2.-1.,1.-vP.y/uRes.y*2.,0,1);}`
export const FS_GL = `#version 300 es
precision highp float; out vec4 o; in vec2 vP; uniform sampler2D uS; uniform vec4 uG,uGp; uniform vec3 uTint; uniform vec4 uLens; uniform float uK; ${SOFT}
uniform float uRy;
float sd(vec2 p){vec2 R=vec2(uGp.x,uRy),q=abs(p-uG.xy-uG.zw*.5)-uG.zw*.5+R;if(q.x<=0.||q.y<=0.)return max(q.x-R.x,q.y-R.y);float n=uGp.w;vec2 u=q/R,a=pow(u,vec2(n-1.));float f=pow(dot(a,u),1./n);return (f-1.)/length(pow(f,1.-n)*a/R);}
vec3 sharp(vec2 p){ vec2 e=vec2(.35*uK,-.35*uK); vec3 c=vec3(0); for(int i=0;i<4;i++) c+=min(textureLod(uS,vec2(p.x+e[i&1],uRes.y-p.y+e[i>>1])/uRes,0.).rgb,vec3(4)); return c*.25; }
void main(){ float d=sd(vP),A=uGp.z; if(d>1.){ float ds=max(sd(vP-vec2(0.,7.*uK)),0.); o=vec4(0,0,0,.42*exp(-ds/(15.*uK))*(1.-smoothstep(30.*uK,64.*uK,ds))*A); return; }
  vec2 e=vec2(.8,0); vec2 n=normalize(vec2(sd(vP+e)-sd(vP-e),sd(vP+e.yx)-sd(vP-e.yx))+1e-5);
  // the round of the edge: how steep it is there, and by how much a look straight down is turned (a refraction of 1.5)
  float bz=min(uLens.y*uK,min(uG.z,uG.w)*.46),k=clamp(1.+d/bz,0.,1.),k4=k*k*k*k,high=pow(max(1.-k4,0.),.25);
  float i=atan(k*k*k/max(high*high*high,.02)),off=tan(i-asin(sin(i)/1.5))*(.55+.45*high)*bz*uLens.x;
  float clear=smoothstep(.12,.75,k); vec3 g=vec3(0);
  if(clear<1.) g=soft(vP-n*off,uGp.y-uLens.z);
  if(clear>0.) g=mix(g,vec3(sharp(vP-n*off*.93).r,sharp(vP-n*off).g,sharp(vP-n*off*1.07).b),clear);
  float l=dot(g,vec3(.3,.6,.1)); g=max(mix(vec3(l),g,1.45),0.); g=g*mix(1.3,1.6,clear)/(1.+max(l,0.)*mix(uLens.w,2.,clear*clear))+vec3(.0040,.0046,.0068);
  // light: in through the top edge and out through the bottom one, a hair of it, and a breath of it inside the round
  float lit=dot(n,normalize(vec2(-.55,-1.))),hot=pow(max(lit,0.),2.5)*.62+pow(max(-lit,0.),4.)*.34+.03;
  vec3 beside=soft(vP+n*26.*uK,4.2)*1.6; beside=beside/(1.+beside);
  float hair=exp(-pow((d+.75*uK)/(.62*uK),2.)),breath=exp((d+.5*uK)/(5.*uK));
  g+=(hair+breath*.07)*(hot*mix(vec3(1),uTint,.2)+beside*.9);
  g*=1.-.30*exp(-pow((d+3.4*uK)/(2.2*uK),2.))*max(-lit,0.);
  g=g/(1.+max(g-.72,0.)*.85); g=pow(g,vec3(1./2.2)); float a=clamp(.5-d,0.,1.)*A; float sh=.42*A; o=vec4(g*a,a+(1.-a)*sh*step(0.,d+.5)); } `
