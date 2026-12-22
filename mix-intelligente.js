/* Music Box - DJ Mix adattivo. Analisi locale, nessun invio dei file audio. */
(function(){
"use strict";
const $=id=>document.getElementById(id);
const isIOS=/iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform==="MacIntel" && navigator.maxTouchPoints>1);
let enabled=true;
try{enabled=localStorage.getItem("mb.djmix")!=="off"}catch(e){/* Storage bloccato */}
const cache=new Map(),pending=new Map(),mixFailures=new Map(),unavailableAnalysis=new Map();
const mobileIntroClips=new Map(),mobileOverlayFailures=new Map(),voiceJobs=new Map();
const mobileClipRetryAt=new Map();let mobileClipFailure=null;
const mobileClipMetrics={ranges:0,fullFetches:0,successes:0,errors:0,method:"",lastError:""};
const STALE_MOBILE_PREVIEW=Symbol("stale mobile intro request");
// Optional DJ work must never delay a real song change or touch offline caches.
let djPlaybackEpoch=0,lastDJTrackChange=0;
const djFetchControllers=new Set();
function abortObsoleteDJWork(){
 if(typeof window!=="undefined")window.MusicBoxCompositeMix?.cancelPreparation?.();
 djPlaybackEpoch++;lastDJTrackChange=Date.now();
 for(const ctrl of djFetchControllers)try{ctrl.abort()}catch(_){}
 djFetchControllers.clear();
 try{window.MusicBoxStretch?.cancel?.()}catch(_){}
}
let offlineTransferPriority=false;
let deepTransferController=null;
function mobileDJMayWork(){
 return !offlineTransferPriority&&
  (!isIOS||(!document.hidden&&Date.now()-lastDJTrackChange>=5500));
}
// The deep DJ index supplies beat/harmonic cues instantly. Preparing an
// optional Safari overlay can decode a whole MP3 and must NOT run while
// a freshly selected native song is buffering.
function iosIndexCanLoadNow(){
 if(!isIOS)return true;
 const audio=bridge()?.audio?.();
 if(!audio||audio.paused||audio.ended)return true;
 if(audio.seeking||audio.readyState<2)return false;
 if(audio.readyState>=4)return true;
 let bufferedAhead=0;
 try{
  for(let i=0;i<audio.buffered.length;i++)
   if(audio.buffered.start(i)<=audio.currentTime+.5&&
      audio.buffered.end(i)>=audio.currentTime)
    bufferedAhead=Math.max(bufferedAhead,audio.buffered.end(i)-audio.currentTime);
 }catch(_){}
 // Give Safari's native song priority over optional multi-megabyte metadata.
 return bufferedAhead>=18;
}
function mobileClipWindow(audio) {
 if(!audio||audio.paused||audio.seeking||document.hidden||audio.readyState<2||
    !mobileDJMayWork())return false;
 const remaining=audio.duration-audio.currentTime;
 if(!Number.isFinite(remaining)||remaining>95||remaining<6)return false;
 let ahead=0;
 try{
  for(let i=0;i<audio.buffered.length;i++){
   if(audio.buffered.start(i)<=audio.currentTime+.5&&
      audio.buffered.end(i)>=audio.currentTime)
    ahead=Math.max(ahead,audio.buffered.end(i)-audio.currentTime);
  }
 }catch(_){}
 // iPhone Safari can keep HAVE_CURRENT_DATA (readyState 2) while the
 // MP3 is already playing with plenty of audio buffered ahead.
 // Plan from metadata normally; decode an optional clip only with headroom.
 return audio.readyState>=4||ahead>=(audio.readyState===2?8:3);
}
// A certified 3-5s blend requires the existing vocal/quiet constraints.
// A short matched drum junction without vocal proof is only a subdued
// preview: the native original remains audible to its measured end.
// An iPhone beat overlap must match measured DRUMS and CHORDS, not BPM alone.
// Independent original-MP3 comparison showed similar BPM/chords are not
// enough: 391->1164/598 had -0.16 aligned rhythmic correlation. Require
// the newly measured 4-second drum/onset profiles before any beat overlay.
// Compare actual positive drum transients after beat-phase alignment.
// Librosa normalizes the quiet onset floor to NEGATIVE values. The old
// signed correlation and its ±125 ms phase veto rejected compatible MP3s
// that the timed DJ player could synchronize on the next real beat.
function onsetPairAgreement(a,b){
 const tail=a?.outroOnset,head=b?.introOnset,n=96;
 if(!Array.isArray(tail)||!Array.isArray(head)||
    tail.length!==n||head.length!==n||
    tail.some(v=>!Number.isFinite(v))||
    head.some(v=>!Number.isFinite(v)))return null;
 // Modern precomputed MP3 fingerprints may have a NEGATIVE librosa onset
 // baseline. Compare both the original absolute attacks and a separate
 // adaptive prominence representation; neither may bypass the other beat,
 // harmonic, lyric or last-audible-note safety certificates.
 const peaks=values=>{
  const sorted=values.slice().sort((x,y)=>x-y);
  const floor=sorted[19],top=sorted[93],range=top-floor;
  if(!Number.isFinite(range)||range<.44)return null;
  const gate=floor+range*.32;
  const raised=values.map(v=>Math.max(0,(v-gate)/range));
  const hits=raised.filter(v=>v>=.48).length;
  return hits>=4&&hits<=34?raised:null;
 };
 function assess(xValues,yValues,threshold,minimumPower,method){
  if(!xValues||!yValues)return null;
  const correlate=(shift,from=0,to=n)=>{
   let dot=0,xx=0,yy=0,hits=0,firstHits=0,secondHits=0,count=0;
   for(let i=from;i<to;i++){
    const j=i+shift;
    if(j<0||j>=n)continue;
    const x=xValues[i],y=yValues[j];
    dot+=x*y;xx+=x*x;yy+=y*y;count++;
    if(x>=threshold&&y>=threshold){
     hits++;
     if(i<48)firstHits++;else secondHits++;
    }
   }
   if(count<(to-from)*.76||xx<minimumPower||yy<minimumPower)return null;
   return {score:dot/Math.sqrt(xx*yy),hits,firstHits,secondHits};
  };
  const zero=correlate(0);if(!zero)return null;
  let best={...zero,shift:0};
  for(let shift=-12;shift<=12;shift++){
   const found=correlate(shift);
   if(found&&(found.score>best.score+.012||
     (Math.abs(found.score-best.score)<=.012&&
      (found.hits>best.hits||
       (found.hits===best.hits&&Math.abs(shift)<Math.abs(best.shift))))))
    best={...found,shift};
  }
  const first=correlate(best.shift,0,48),
    second=correlate(best.shift,48,96);
  const lagMs=Math.abs(best.shift*4000/n);
  const preciseShift=lagMs<=190||
   (lagMs<=310&&best.score>=.92&&
    first?.score>=.85&&second?.score>=.85&&best.hits>=5);
  const certified=best.score>=.61&&preciseShift&&
   Number.isFinite(first?.score)&&first.score>=.40&&
   Number.isFinite(second?.score)&&second.score>=.40&&
   best.hits>=3&&best.firstHits>=1&&best.secondHits>=1;
  return {atZero:zero.score,best:best.score,lagMs:best.shift*4000/n,
   firstHalf:first?.score??null,secondHalf:second?.score??null,
   matchedHits:best.hits,method,certified};
 }
 const raw=assess(tail.map(v=>Math.max(0,v)),head.map(v=>Math.max(0,v)),
  1.2,1.5,"absolute");
 const prominent=assess(peaks(tail),peaks(head),.48,.65,"prominence");
 // Preserve every previously certified true beat. The adaptive method may
 // add only independently measured multi-attack evidence, never a guessed
 // tempo match or a shorter/unsafe vocal ending.
 if(raw?.certified)return raw;
 if(prominent?.certified)return prominent;
 return raw&&prominent?(raw.best>=prominent.best?raw:prominent):
  raw||prominent;
}
function iphoneBeatPairCertified(a,b,cue){
 if(!cue)return false;
 if(cue.measuredFullBeat===true||cue.structuralBeat===true)return fullBeatCueCertified(a,b,cue);
 const beatLike=cue.kind==="snap"||cue.kind==="beat"||
  cue.measuredBeatBridge||cue.rhythmicUnderlay||cue.strongBeatBridge;
 if(!beatLike)return true;
 if(cue.earlyBeatJoin===true){
  const expected=earlyMatchedBar(a,b,a?.duration);
  return !!expected&&Math.abs(expected.begin-cue.begin)<.065&&
    Math.abs(expected.end-cue.end)<.065;
 }
 if(cue.rhythmicGridJoin===true)
  return !!rhythmicGridEvidence(a,b)&&
   (cue.measuredRhythmicRelease!==true||
    (rhythmicGridEvidence(a,b)?.longCompatible===true&&
     onsetPairAgreement(a,b)?.certified===true))&&
   beatWindowContainsAudibleMusic(a,cue)&&
   ((cue.kind==="snap"&&cue.fade>=.75&&cue.fade<=1.36)||
    (cue.kind==="beat"&&cue.quietCertified===true&&cue.fade>=3.5));
 if(cue.pulseUnderlay===true)
  return cue.kind==="snap"&&onsetPairAgreement(a,b)?.certified===true&&
   !!measuredPulseUnderlay(a,b,a?.duration)&&
   Number.isFinite(cue.fade)&&cue.fade>=.62&&cue.fade<=1.04; // neutral quiet fade, not a claimed beat match
 if(!beatWindowContainsAudibleMusic(a,cue))return false;
 if(!a||!b||a.durationMismatch||b.durationMismatch||
    !Number.isFinite(a.bpm)||!Number.isFinite(b.bpm)||
    a.beatConfidence<.20||b.beatConfidence<.20)return false;
 const ratios=[.5,1,2].map(k=>a.bpm/(b.bpm*k));
 const tempo=ratios.reduce((best,r)=>
  Math.abs(Math.log2(r))<Math.abs(Math.log2(best))?r:best);
 if(tempo<.965||tempo>1.035)return false;
 const harmony=similarNotes(a,b),drums=grooveAgreement(a,b);
 if(onsetPairAgreement(a,b)?.certified!==true)return false;
 if(harmony?.matches!==true||!Number.isFinite(harmony.focused)||
    harmony.focused<.79||!Number.isFinite(harmony.phrase)||
    harmony.phrase<.68||
    !(harmony.alignment?.matches===true||
      (!harmony.alignment&&harmony.focused>=.92&&harmony.phrase>=.86)))
  return false;
 if(!drums||drums.score<.82||
    !Number.isFinite(drums.correlation)||drums.correlation<.64)
  return false;
 const key=camelotMatch(a,b);
 if(key.weight>=.14&&key.score<.54)return false;
 return true;
}
// A quiet fade is NOT a beat match. Only crossfade if actual MP3 analysis
// proves the outgoing song is already silent or has a settled musical decay.
// On desktop a beat match needs real rhythmic AND harmonic agreement.
// BPM alone or a quiet outro is not enough to certify any DJ cut.
function desktopBeatPairCertified(a,b,p){
 if(!p)return false;
 if(p.nativeCleanTail)return !!validateNativeCleanTailCue(a?.structuralBeatPlans?.[b?.sha],p,a,b,a?.duration);
 if(p.measuredFullBeat===true||p.structuralBeat===true)return fullBeatCueCertified(a,b,p);
 if(!["beat","snap","phrase"].includes(p.kind)&&
    !p.measuredBeatBridge&&!p.rhythmicUnderlay&&!p.strongBeatBridge)return true;
 if(p.earlyBeatJoin===true){
  const expected=earlyMatchedBar(a,b,a?.duration);
  return !!expected&&Math.abs(expected.begin-p.begin)<.065&&
    Math.abs(expected.end-p.end)<.065;
 }
 if(p.rhythmicGridJoin===true)
  return !!rhythmicGridEvidence(a,b)&&
   (p.measuredRhythmicRelease!==true||
    (rhythmicGridEvidence(a,b)?.longCompatible===true&&
     onsetPairAgreement(a,b)?.certified===true))&&
   beatWindowContainsAudibleMusic(a,p)&&
   ((p.kind==="snap"&&p.fade>=.75&&p.fade<=1.36)||
    (p.kind==="beat"&&p.quietCertified===true&&p.fade>=3.5));
 if(p.pulseUnderlay===true)
  return p.kind==="snap"&&onsetPairAgreement(a,b)?.certified===true&&
   !!measuredPulseUnderlay(a,b,a?.duration)&&
   Number.isFinite(p.fade)&&p.fade>=.62&&p.fade<=1.04;
 if(!beatWindowContainsAudibleMusic(a,p))return false;
 if(!a||!b||a.durationMismatch||b.durationMismatch||
    !Number.isFinite(a.bpm)||!Number.isFinite(b.bpm)||
    a.beatConfidence<.20||b.beatConfidence<.20||
    !beatBearingIntro(b,.39))return false;
 const ratios=[.5,1,2].map(k=>a.bpm/(b.bpm*k));
 const speed=ratios.reduce((x,y)=>Math.abs(Math.log2(x))<
  Math.abs(Math.log2(y))?x:y);
 if(!Number.isFinite(speed)||speed<.963||speed>1.037)return false;
 const n=similarNotes(a,b),g=grooveAgreement(a,b);
 if(onsetPairAgreement(a,b)?.certified!==true)return false;
 if(n.matches!==true||!Number.isFinite(n.focused)||n.focused<.79||
    !Number.isFinite(n.phrase)||n.phrase<.68||
    !g||g.score<.80||!Number.isFinite(g.correlation)||
    g.correlation<.60)return false;
 if(n.alignment&&n.alignment.score>0&&
    (!n.alignment.matches||n.alignment.weakest<.52))return false;
 const key=camelotMatch(a,b);
 return key.weight<.14||key.score>=.55;
}
// The raw MP3 audio audit found two "certified" 391->1164/598 bridges
// whose proposed mix STARTS AFTER the source music stopped (128.94s vs
// 127.3s). Similar global notes and RMS grooves are not actual beat joins.
function beatWindowContainsAudibleMusic(a,cue){
 if(!a||!cue||!Number.isFinite(a.last)||
    !Number.isFinite(cue.begin)||!Number.isFinite(cue.end)||
    cue.end<=cue.begin||cue.begin<0)return false;
 if(cue.earlyBeatJoin===true)
  return !!a.outroOnsetWindows?.some(win=>
   Math.abs(win.start-cue.earlyWindowStart)<.05&&
   Number(win.levelRatio)>=.23&&cue.begin>=win.start-.2&&
   cue.begin<win.end-.25&&cue.end<=a.last+.15&&
   cue.end>=a.last-.2&&cue.preserveTail===true);
 // A real final beat can be followed by its natural reverb and then
 // several seconds of encoded silence. The strict release bridge starts
 // WHILE the final instrumental pulses are still audible, keeps the release,
 // and finishes BEFORE the silent tail. It is never certified by BPM alone.
 if(cue.measuredRhythmicRelease===true){
  const r=a.dropRelease,impact=Number(r?.lastImpactAt);
  const voiceProof=Number.isFinite(a.lastLyricAt)&&
    a.lastLyricAt<=cue.begin-5.5||
    a.voiceModel&&Number.isFinite(a.voiceScannedEnd)&&
    a.voiceScannedEnd>=a.last-.75&&
    (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<=cue.begin-3);
  return !!r&&r.score>=.76&&r.quietLevel<=.18&&
   a.protectedEnding!==true&&Number.isFinite(impact)&&
   Number.isFinite(r.releaseAt)&&r.releaseAt>=impact&&
   Number.isFinite(a.duration)&&a.duration-a.last>=-.2&&
   a.duration-a.last<=12&&voiceProof&&
   (!Number.isFinite(a.lastLyricAt)||a.lastLyricAt<=cue.begin-5.5)&&
   (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<=cue.begin-3)&&
   cue.kind==="beat"&&cue.begin<=impact-1.1&&
   cue.begin>=impact-4.25&&cue.end>=a.last-.2&&
   cue.end<=a.last+.15&&cue.fade>=3.5&&cue.fade<=6.2;
 }
 // Do not play a beat-match in encoded silence or after a long musical
 // decay. Allow 350ms for 100ms RMS-window measurement uncertainty.
 if(cue.end>a.last+.35)return false;
 // Compare the actual LAST musical transients, not any later
 // reverberation/recorded silence. The PCM onset index covers only 4s.
 const edge=Number.isFinite(a.dropRelease?.lastImpactAt)?
  Math.min(a.last,a.dropRelease.lastImpactAt+.20):a.last;
 if(cue.begin<edge-4.25||cue.end>edge+.45)return false;
 const fade=cue.end-cue.begin;
 const audible=Math.min(cue.end,edge)-cue.begin;
 const needed=cue.kind==="snap"?
   Math.min(.48,fade*.55):
   Math.min(1.8,Math.max(1.1,fade*.45));
 return audible>=needed;
}
function iphoneQuietReleaseCertified(a,cue){
 if(!cue)return false;
 // Distinct measured, vocal-safe release without BPM matching.
 if(cue.tempoFreeRelease===true)
  return cue.kind==="soft"&&cue.quietCertified===true&&
   a?.protectedEnding!==true&&a?.dropRelease?.score>=.72&&
   a?.dropRelease?.quietLevel<=.21&&
   Number.isFinite(cue.begin)&&
   a.dropRelease.releaseAt<=cue.begin-.4;

 if(!["soft","fade","rise"].includes(cue.kind))return true;
 if(!a||cue.quietCertified!==true||a.protectedEnding===true||
    !Number.isFinite(cue.begin)||!Number.isFinite(cue.end))return false;
 const digital=Boolean(a.confidentTail===true&&
   Number.isFinite(a.last)&&cue.begin>=a.last-.35);
 const gap=Boolean(a.outroGap&&
   Number.isFinite(a.outroGap.start)&&Number.isFinite(a.outroGap.end)&&
   cue.begin>=a.outroGap.start&&cue.end<=a.outroGap.end+.15);
 const release=a.dropRelease;
 const decayed=Boolean(release&&
   Number.isFinite(release.releaseAt)&&release.releaseAt<=cue.begin-.3&&
   Number.isFinite(release.quietLevel)&&release.quietLevel<=.15&&
   Number(release.score)>=.76&&
   (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<=cue.begin-1.4)&&
   (!Number.isFinite(a.lastLyricAt)||a.lastLyricAt<=cue.begin-4));
 return digital||gap||decayed;
}
// A failed strict beatmatch must not erase a VERIFIED, already-decaying
// outro. Use a neutral overlap only after the final impact has fallen away.
// This never certifies two unrelated drum patterns as the same beat.
function certifiedNeutralBridge(a,b,dur){
 const release=a?.dropRelease;
 if(!release||!a||!b||a.durationMismatch||b.durationMismatch||
    a.protectedEnding===true||!Number.isFinite(a.duration)||
    !Number.isFinite(dur)||Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.last)||!Number.isFinite(release.releaseAt)||
    !Number.isFinite(release.lastImpactAt)||release.score<.78||
    release.quietLevel>.15||a.last-release.releaseAt<2.9||
    release.releaseAt<release.lastImpactAt||
    !hasImmediateMusicalIntro(b)||b.introDrive<.36||
    (Number.isFinite(a.lastLyricAt)&&
     a.lastLyricAt>release.releaseAt-4)||
    (Number.isFinite(a.lastVoiceAt)&&
     a.lastVoiceAt>release.releaseAt-2.5)||
    (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<1.8)||
    (Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<1.8))
   return null;
 const end=Math.min(dur-.04,a.last+.07);
 const begin=Math.max(release.releaseAt+.4,end-4.8,
   Number.isFinite(a.lastLyricAt)?a.lastLyricAt+4:0,
   Number.isFinite(a.lastVoiceAt)?a.lastVoiceAt+1.8:0);
 const fade=end-begin;
 if(!Number.isFinite(fade)||fade<2.35||fade>5||
    begin<20||end-begin<=0)return null;
 const trim=a.confidentTail===true&&dur-a.last>=1.65;
 return {kind:"soft",begin,end,fade,
  entry:musicalIntroEntry(b),tempo:1,gain:1,score:null,
  quietCertified:true,neutralRelease:true,
  safeOutroAt:begin,verifiedDecayAfterLyrics:true,
  decayReleaseAt:release.releaseAt,
  silenceTrim:trim,trailing:trim?dur-end:0,
  preserveTail:true,softTailTrim:false};
}
// Cross-tempo soft segue after a measured and vocal-safe quiet release.
// This NEVER claims matched beats, tempo stretching or an instrumental
// section inferred from a missing speech detection.
function tempoFreeReleaseBridge(a,b,dur){
 const r=a?.dropRelease;
 if(isIOS||!a||!b||a.durationMismatch||b.durationMismatch||
    a.protectedEnding===true||!Number.isFinite(dur)||
    !Number.isFinite(a.duration)||Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.last)||a.last<28||dur-a.last>10||
    !r||![r.releaseAt,r.lastImpactAt,r.quietLevel,r.score].every(Number.isFinite)||
    r.score<.72||r.quietLevel>.21||r.releaseAt<r.lastImpactAt||
    a.last-r.releaseAt<2.6||a.last-r.releaseAt>6.5||
    !hasImmediateMusicalIntro(b)||Number(b.introDrive)<.39)return null;
 // A last LRC cue is a line onset, NOT the singer's exit.
 const lyricSafe=Number.isFinite(a.lastLyricAt)&&
   a.lastLyricAt<=r.releaseAt-4.5;
 const scannedSafe=Boolean(a.voiceModel&&Number.isFinite(a.voiceScannedEnd)&&
   a.voiceScannedEnd>=a.last-.75&&Number.isFinite(a.lastVoiceAt)&&
   a.lastVoiceAt<=r.releaseAt-2.5);
 if((!lyricSafe&&!scannedSafe)||
    (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>r.releaseAt-2.5)||
    (Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<2)||
    (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<2))return null;
 const end=Math.min(dur-.035,a.last+.055);
 const begin=Math.max(r.releaseAt+.5,end-4.55,
   Number.isFinite(a.lastLyricAt)?a.lastLyricAt+4.5:0,
   Number.isFinite(a.lastVoiceAt)?a.lastVoiceAt+2.5:0);
 const fade=end-begin;
 if(begin<26||fade<2.25||fade>4.7)return null;
 const trim=a.confidentTail===true&&dur-a.last>=1.65;
 return {kind:"soft",begin,end,fade,entry:musicalIntroEntry(b),
  tempo:1,gain:1,preserveTail:true,quietCertified:true,
  tempoFreeRelease:true,safeOutroAt:begin,softTailTrim:false,
  silenceTrim:trim,trailing:trim?dur-end:0};
}
function mobileMixAllowed(plan,ending,lastLyricAt) {
 // Native element adoption is deliberately desktop-only; never send this
 // class through iOS's decoded-preview/native-seek fallback.
 if(plan?.nativeCleanTail)return false;
 if((plan?.measuredFullBeat||plan?.structuralBeat)&&plan.sourceSha===ending?.sha&&
    typeof window!=="undefined"&&window.MusicBoxCompositeMix?.supports?.(plan))return true;
 if(plan?.structuralBeat)return false;
 // Safari can ignore HTMLMediaElement.volume. A hot two-track sum that
 // requires shared output headroom cannot be made safe by turning down
 // only the WebAudio intro. Keep its native fallback until a common bus
 // has been verified on the device.
 if(plan?.measuredFullBeat&&Number.isFinite(plan.outputHeadroom)&&plan.outputHeadroom<1)return false;
 if(plan?.measuredFullBeat===true)
  return (!!ending?.pcmBeatPlans?.[plan.targetSha]||!!pcmTransitionSection(ending,"outro"))&&
   plan.sourceSha===ending.sha&&(plan.percussiveIntro||Math.abs(plan.tempo-1)<=.002||
    typeof window!=="undefined"&&!!window.MusicBoxStretch)&&plan.kind==="beat"&&
   plan.quietCertified===false&&plan.nativeTailFullBeat===true&&plan.preserveTail===true&&
   plan.measuredBeatCount>=8&&plan.beatPulseAgreement>=.90&&
   plan.measuredPlacementError<=.040&&plan.grooveScore>=.36&&
   (plan.measuredPulseMode?plan.measuredBeatCount>=12&&plan.beatPulseAgreement>=.95&&
    plan.measuredPlacementError<=.025&&plan.fullPulseFirst>=5&&plan.fullPulseSecond>=5&&
    plan.fullPulseAttackSupport>=.90:plan.fullOnsetFirst>=.22&&plan.fullOnsetSecond>=.22)&&
   (plan.percussiveIntro?[2,3].includes(plan.introPcmVersion)&&plan.introTonalRatioMax<=.12&&
    plan.introTonalPeakMax<=.23&&plan.introMeasuredRmsMin>=.005&&plan.introTonalFrames>=6:
    plan.harmonicMode==="compatible-key"?plan.harmonicKeyConfidence>=.70&&
    plan.harmonicDissonanceMax<=.05&&plan.harmonicRawDissonanceMax<=.45:
    plan.harmonicScore>=.78&&plan.harmonicWeakest>=.60)&&
   plan.fade>=4.5&&plan.fade<=(plan.fullBeatSearchVersion===2?16:8)&&
   Math.abs(plan.end-ending.duration)<.1;

 if(plan?.neutralAmbientUnderlay===true)
  return false; // <=9% plus low-pass is not proof the original intro was heard.
 if(plan?.postMusicalTailUnderlay===true)
  return !!ending&&plan.kind==="postlude"&&plan.preserveTail===true&&
   ending.protectedEnding!==true&&Number.isFinite(ending.last)&&
   plan.begin>=ending.last+.25&&Math.abs(ending.duration-plan.end)<.2&&
   (!Number.isFinite(lastLyricAt)||lastLyricAt<=plan.begin-5)&&
   plan.fade>=1.8&&plan.fade<=11.4;
 if(plan?.independentLowBand===true)
  return !!ending&&plan.kind==="underlay"&&
   plan.measuredWindowUnderlay===true&&plan.drumOnlyUnderlay===true&&
   plan.preserveTail===true&&plan.measuredBeatPlacement===true&&
   Number(plan.beatPulseAgreement)>=.90&&
   Number.isFinite(plan.measuredPlacementError)&&
   plan.measuredPlacementError>=0&&
   Number(plan.measuredPlacementError)<=.055&&
   Number.isFinite(plan.grooveScore)&&
   Number(plan.underlayVolume)>0&&Number(plan.underlayVolume)<=.09&&
   Math.abs(ending.duration-plan.end)<.20&&
   plan.fade>=4.5&&plan.fade<=11.8;
 if(plan?.subduedRhythmicUnderlay===true)
  return !!ending&&plan.kind==="underlay"&&plan.preserveTail===true&&
   Math.abs(ending.duration-plan.end)<.2&&
   plan.grooveScore>=.65&&plan.fade>=2.25&&plan.fade<=11.8;
 if(!plan||!Number.isFinite(plan.begin)||!Number.isFinite(plan.end)||
    plan.end<=plan.begin)return false;
 // There is no audible overlapping beat: the original MP3 has ALREADY
 // reached certified digital silence. Do not treat this as beatmatching.
 if(plan.mobileSilentBridge===true&&plan.certifiedSilentBridge===true){
  return plan.kind==="soft"&&!!ending&&ending.confidentTail===true&&
   ending.protectedEnding!==true&&Number.isFinite(ending.last)&&
   plan.begin>=ending.last+.23&&plan.fade>=.65&&plan.fade<=1.70&&
   (!Number.isFinite(lastLyricAt)||lastLyricAt<ending.last-.75)&&
   (!Number.isFinite(ending.lastVoiceAt)||ending.lastVoiceAt<ending.last-.75);
 }
 if(plan.vocalBeatUnderlay===true){
  return !!ending&&plan.earlyBeatJoin===true&&
   plan.kind==="beat"&&plan.measuredBeatBridge===true&&
   plan.rhythmicGridJoin===true&&plan.preserveTail===true&&
   Number.isFinite(ending.last)&&
   Number.isFinite(lastLyricAt)&&lastLyricAt<=plan.end-2.5&&
   Number.isFinite(plan.vocalEndAt)&&
   plan.vocalEndAt<=plan.end-.055&&
   plan.beatGridScore>=.34&&plan.earlyOnsetAgreement>=.62&&
   plan.fade>=4.5&&plan.fade<=9.6&&
   (plan.voiceConfirmedUnderlay===true?
    ending.voiceModel&&Number.isFinite(ending.lastVoiceAt)&&
      Math.abs(ending.lastVoiceAt-plan.vocalEndAt)<=.20&&
      Number.isFinite(ending.voiceScannedEnd)&&
      ending.voiceScannedEnd>=ending.last-.75:
    !ending.voiceModel&&plan.end>=ending.duration-.55);
 }
 // Allow an independently measured grid to pass on iPhone even when
 // two different percussion timbres do not share the same RMS shape.
 if(plan.rhythmicGridJoin===true&&plan.kind==="snap")
  return !!ending&&ending.durationMismatch!==true&&
   plan.preserveTail===true&&plan.beatGridScore>=.67&&
   plan.fade>=.75&&plan.fade<=1.36&&
   (!Number.isFinite(lastLyricAt)||lastLyricAt<=plan.begin-4)&&
   (!Number.isFinite(ending.lastVoiceAt)||
     ending.lastVoiceAt<=plan.begin-2.5);
 if(plan.rhythmicUnderlay&&plan.measuredBeatBridge&&plan.preserveTail){
  // Low-volume unverified overlay: never duck the native Safari player.
  return !!ending&&Number.isFinite(ending.duration)&&
   Math.abs(ending.duration-plan.end)<13&&
   plan.grooveScore>=.77&&plan.score>=50&&
   (plan.kind==="snap"?plan.fade>=.60&&plan.fade<=1.06:
    plan.kind==="beat"&&plan.vocalVerifiedBeat===true)&&
   (!Number.isFinite(lastLyricAt)||lastLyricAt<=plan.begin-4)&&
   (!Number.isFinite(ending.lastVoiceAt)||
    ending.lastVoiceAt<=plan.begin-2.5);
 }
 if(plan.kind==="snap"){
  if(!plan.measuredBeatBridge||plan.fade<.46)return false;
  if(plan.voiceVerifiedMicroBridge)return true;
  return plan.fade<=.86&&plan.preserveTail===true&&
   plan.grooveScore>=.76&&plan.score>=70&&
   !!ending&&ending.protectedEnding!==true&&
   (!Number.isFinite(lastLyricAt)||lastLyricAt<=plan.begin-4)&&
   (!Number.isFinite(ending.lastVoiceAt)||
     ending.lastVoiceAt<=plan.begin-2.5);
 }
 return ["beat","soft","fade","rise"].includes(plan.kind)&&
  plan.fade>=(plan.kind==="beat"?3.5:2.35)&&
  plan.quietCertified===true&&Number.isFinite(plan.safeOutroAt);
}
function rememberMobileClip(key,decoded,info){
 if(!isIOS||!decoded||!info)return;
 try{
  const rate=decoded.sampleRate;
  // The actual first musical beat can be later than the digital silence.
  // Keep it within the bounded decoded preview.
  const start=Math.max(0,musicalIntroEntry(info)-.2);
  const offset=Math.floor(start*rate);
  // Longer bounded preview covers delayed Safari startup.
   const seconds=Number.isFinite(info.pcmIntroSeconds)?clamp(info.pcmIntroSeconds,14,24):14;
   const count=Math.min(Math.floor(seconds*rate),decoded.length-offset);
  if(count<rate*4)return;
  const channels=[];
  for(let c=0;c<Math.min(2,decoded.numberOfChannels);c++)
   channels.push(new Float32Array(decoded.getChannelData(c).subarray(offset,offset+count)));
  if(!channels.length)return;
  mobileIntroClips.delete(key);
  mobileIntroClips.set(key,{start,rate,channels});
  while(mobileIntroClips.size>1)mobileIntroClips.delete(mobileIntroClips.keys().next().value);
 }catch(e){} // Do not compromise the normal player
}

// Persist only lightweight analysis measurements (never MP3 data). Keep the
// storage separate from Music Box audio caches and tolerate private browsing.
const ANALYSIS_VERSION=29; // start mismatched neutral fades at measured release, not near playback end
// Serial decoding keeps Safari from allocating multiple full-song PCM buffers.
let mobileDecodeQueue=Promise.resolve();
let analysisDbPromise=null;
function analysisDatabase(){
 if(analysisDbPromise)return analysisDbPromise;
 if(typeof indexedDB==="undefined")return Promise.resolve(null);
 analysisDbPromise=new Promise(resolve=>{
  try{
   const req=indexedDB.open("musicbox-dj-analysis",1);
   req.onupgradeneeded=()=>{
    const db=req.result;
    if(!db.objectStoreNames.contains("records")){
     const store=db.createObjectStore("records",{keyPath:"url"});
     store.createIndex("when","when");
    }
   };
   req.onsuccess=()=>resolve(req.result);
   req.onerror=()=>resolve(null);
   req.onblocked=()=>resolve(null);
  }catch(e){resolve(null)}
 });
 return analysisDbPromise;
}
// Deep DJ index measures real MP3 audio in bounded cloud batches.
// New or offline songs still fall back to local waveform analysis.
let deepIndex=null,deepIndexPromise=null,deepRetryAfter=0,deepRetryTimer=null,deepLoadFailures=0;
let deepRefreshNeeded=false,deepRefreshAttemptAt=0,deepRefreshRunning=false;
let pendingDeepTrackIds=new Set(),deepPendingScope="";
function unresolvedDeepTracks(app){
 const tracks=new Map((app?.allTracks?.()||[]).map(t=>[t.id,t]));
 return new Set([...pendingDeepTrackIds].filter(id=>{
  const t=tracks.get(id);
  return t&&/(?:^|\/)songs\/[A-Za-z0-9/_-]+\.mp3(?:[?#]|$)/i.test(String(t.file||t.url||""))&&!deepLookup(t);
 }));
}
function deepRefreshAllowed(state){
 if(!state.needed||state.running||!state.enabled||state.hidden||state.offline||
    state.transferring||state.mixing||state.seeking||state.now<state.retryAfter||
    (state.attemptAt>0&&state.now-state.attemptAt<15*60000))return false;
 if(state.paused)return true;
 return state.readyState>=3&&state.bufferedAhead>=10&&state.remaining>45;
}
function refreshNewTrackIndex(app,audio){
 if(!deepRefreshNeeded||deepRefreshRunning)return;
 let ahead=0;
 try{for(let i=0;i<audio?.buffered?.length;i++)
  if(audio.buffered.start(i)<=audio.currentTime&&audio.buffered.end(i)>=audio.currentTime)
   ahead=audio.buffered.end(i)-audio.currentTime;
 }catch(_){}
 if(!deepRefreshAllowed({needed:deepRefreshNeeded,running:deepRefreshRunning,enabled,
  hidden:document.hidden,offline:typeof navigator!=='undefined'&&navigator.onLine===false,
  transferring:offlineTransferPriority||app?.offlineBusy?.(),mixing:mixing||!!active||!!mobileActive,
  seeking:audio?.seeking||Date.now()<seekRecoveryUntil,now:Date.now(),retryAfter:deepRetryAfter,
  attemptAt:deepRefreshAttemptAt,paused:!audio||audio.paused||audio.ended,
  readyState:audio?.readyState,bufferedAhead:ahead,remaining:audio?.duration-audio?.currentTime}))return;
 pendingDeepTrackIds=unresolvedDeepTracks(app);
 if(!pendingDeepTrackIds.size){deepRefreshNeeded=false;return}
 deepRefreshRunning=true;deepRefreshAttemptAt=Date.now();
 // Revalidate server metadata, never download models or MP3s here. Keep the
 // request pending while a just-imported recording awaits its hourly batch.
 loadDeepIndex(true).then(()=>{
  pendingDeepTrackIds=unresolvedDeepTracks(app);
  deepRefreshNeeded=pendingDeepTrackIds.size>0;
 }).catch(()=>{}).finally(()=>{deepRefreshRunning=false});
}
// Existing timed lyrics are useful for SAFETY only: an LRC line marks
// the beginning of words, not the moment the singer stopped singing.
// Offline-built SHA/duration-bound metadata adds conservative guards.
// It NEVER sets voiceModel, lastVoiceAt or asserts a vocal-free outro.
let djLyricBoundaries=null,djLyricMetaRequested=false;
function withGuardedLRC(audio){
 if(!audio||!djLyricBoundaries)return audio;
 const sha=String(audio.sha||"").toLowerCase(),bound=djLyricBoundaries[sha];
 if(!bound||bound.sha!==sha||
    bound.provenance!=="existing-synced-lrc-not-vocal-model"||
    !Number.isFinite(bound.duration)||!Number.isFinite(audio.duration)||
    Math.abs(bound.duration-audio.duration)>.55||
    !Number.isFinite(bound.firstLyricAt)||
    !Number.isFinite(bound.lastLyricAt)||
    !Number.isFinite(bound.firstLrcAt)||
    !Number.isFinite(bound.lastLrcAt)||
    bound.firstLyricAt<0||bound.lastLyricAt>audio.duration+.1||
    bound.firstLyricAt>bound.lastLyricAt||
    bound.lastLyricAt<bound.lastLrcAt+Math.min(5,audio.duration-bound.lastLrcAt)-.1||
    bound.lineCount<4)return audio;
 return {...audio,
  // Existing local vocal evidence must NEVER be overwritten by lyrics.
  firstLyricAt:Number.isFinite(audio.firstLyricAt)?
   Math.min(audio.firstLyricAt,bound.firstLyricAt):bound.firstLyricAt,
  lastLyricAt:Number.isFinite(audio.lastLyricAt)?
   Math.max(audio.lastLyricAt,bound.lastLyricAt):bound.lastLyricAt,
  ...(Array.isArray(bound.starts)&&bound.starts.length>=3&&bound.starts.every((t,i)=>
    Number.isFinite(t)&&t>=0&&t<=audio.duration+.1&&(!i||t>=bound.starts[i-1]))?{lyricStarts:bound.starts}:{}),
  lrcBoundarySource:bound.provenance,lrcSourceKey:bound.sourceKey};
}
function loadDJLyricBoundaries(){
 if(djLyricMetaRequested||!deepIndex||offlineTransferPriority||
    bridge()?.offlineBusy?.())return;
 djLyricMetaRequested=true;
 fetch("dj-lyric-boundaries.json",{cache:"no-cache"})
  .then(r=>r.ok?r.json():null).then(json=>{
   if(json?.version!==1||!json.entries||
      typeof json.entries!=="object"||
      Array.isArray(json.entries))return;
   djLyricBoundaries=json.entries;
   if(enabled&&!mixing&&!active&&!mobileActive){
    plannedFor="";plan=null;planEpoch++;
    planRetryAt=0;planRetryCount=0;lastPlanMissing=false;
    shuffleGeneration++;shuffleBusy=false;shuffleRunFor="";
    shuffleRetryAt=0;shuffleAttempts=0;
   }
  }).catch(()=>{djLyricMetaRequested=false;});
}
// Infer tempo only from actual tracked beat timestamps, never synthetic BPM.
// beatGrid.anchors stores every second measured beat (120 / seconds apart).
function verifiedIndexedGridTempo(entry){
 const anchors=entry?.beatGrid?.anchors;
 if(!entry||entry.tempoRefined===true||entry.beatGrid?.reliable!==true||
    !Array.isArray(anchors)||anchors.length<9)return entry;
 const beats=anchors.map(Number);
 if(beats.some(t=>!Number.isFinite(t)))return entry;
 const gaps=beats.slice(1).map((t,i)=>t-beats[i]);
 if(gaps.some(t=>t<.56||t>2.2))return entry;
 const median=values=>{
  const sorted=[...values].sort((a,b)=>a-b),n=sorted.length;
  return n%2?sorted[(n-1)/2]:(sorted[n/2-1]+sorted[n/2])/2;
 };
 const period=median(gaps);
 const error=median(gaps.map(g=>Math.abs(g-period)));
 if(!(period>0)||error>period*.018||
    gaps.filter(g=>Math.abs(g-period)>period*.055).length>1)return entry;
 const measured=120/period,old=Number(entry.bpm);
 if(!Number.isFinite(old)||old<55||old>210||
    measured<55||measured>210||
    Math.abs(Math.log2(measured/old))>.09||
    Math.abs(measured-old)<.15)return entry;
 return {...entry,bpm:+measured.toFixed(3),
  indexedBpmOriginal:old,tempoVerifiedByGrid:true};
}
function steMixEnabled(app=typeof bridge==="function"?bridge():null){
 return app?.profile?.()==="Ste";
}
function deepLookup(track){
 if(!deepIndex||!track)return null;
 let keys;
 if(steMixEnabled()){
  // Use the effective playback path, not the catalogue filename. The
  // Gym profile can substitute songs/bassi/* without changing the track ID.
  const source=String((typeof bridge==="function"&&bridge()?.mixUrl?.(track))||
   track.url||track.file||"").split(/[?#]/,1)[0];
  const canonical=source.match(/^https:\/\/raw\.githubusercontent\.com\/stefanovillaggio8-dot\/(music-box-brani|music-box)\/(?:refs\/heads\/)?(main|mobile-audio)\/(songs\/[A-Za-z0-9/_-]+\.mp3)$/i);
  if(canonical){
   const [,repo,branch,path]=canonical;
   const origin=repo.toLowerCase()==="music-box-brani"?
    (branch==="main"?"audio":null):branch==="main"?"app":"mobile";
   if(!origin)return null;
   keys=[origin+"/"+path];
  }else{
   // Relative and home-server mirrors cannot prove which repository
   // supplied a same-named recording. A collision is safe only when all
   // records identify the exact same bytes (Git blob SHA).
   const local=source.match(/^(?:\.\/|\/)?(songs\/[A-Za-z0-9/_-]+\.mp3)$/i)||
    source.match(/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|(?:10|100|192\.168|172\.(?:1[6-9]|2[0-9]|3[01]))(?:\.\d{1,3}){1,3}|[A-Za-z0-9.-]+\.(?:local|ts\.net))(?::[0-9]{1,5})?\/(songs\/[A-Za-z0-9/_-]+\.mp3)$/i);
   if(!local)return null;
   keys=["audio/"+local[1],"mobile/"+local[1],"app/"+local[1]];
   const matches=keys.map(key=>deepIndex.entries?.[key]).filter(Boolean);
   if(matches.length>1){
    const sha=matches[0]?.sha;
    if(!/^[a-f0-9]{40}$/i.test(sha||"")||
       matches.some(value=>value.sha!==sha))return null;
   }
  }
 }else{
  const raw=String(track.file||track.url||"");
  const path=raw.match(/(?:^|\/)(songs\/[A-Za-z0-9/_-]+\.mp3)(?:[?#]|$)/i)?.[1];
  if(!path)return null;
  // The same songs/name.mp3 can exist in THREE different Git repos.
  // For a known source URL its own decoded waveform must be used; do not
  // silently substitute a same-named recording with different beats.
  const address=String(track.url||track.file||"");
  const origin=/\/stefanovillaggio8-dot\/music-box-brani\/(?:main|refs\/heads\/main)\//i.test(address)?
   "audio":/\/stefanovillaggio8-dot\/music-box\/(?:mobile-audio|refs\/heads\/mobile-audio)\//i.test(address)?
   "mobile":/\/stefanovillaggio8-dot\/music-box\/(?:main|refs\/heads\/main)\//i.test(address)?
   "app":null;
  keys=origin?[origin+"/"+path]:
   ["audio/"+path,"mobile/"+path,"app/"+path];
 }
 for(const key of keys){
  let value=deepIndex.entries?.[key];
  // Old offline metadata predates the entrance revocations. Keep its basic
  // measurements and original downloads, but do not arm its static audio
  // plans until the compatible metadata has arrived.
  if(value&&deepIndex.introExposureRevision!==2&&(value.structuralBeatPlans||value.pcmBeatPlans)){
   value={...value};delete value.structuralBeatPlans;delete value.pcmBeatPlans;
  }
  if(value?.status==="ok"&&/^(librosa-onsets-chroma-rms-v1|librosa-onsets-chroma-rms-v2|librosa-onsets-chroma-rms-v3-windows|librosa-onsets-chroma-rms-v4-windows|librosa-onsets-chroma-rms-v5-verified-beats|librosa-onsets-chroma-rms-v6-phrases|librosa-onsets-chroma-rms-v8-harmonic-sections)$/.test(value.analyzer||"")&&
     Number.isFinite(value.duration)&&value.duration>=26&&
     Array.isArray(value.chroma)&&value.chroma.length===12)return typeof withGuardedLRC==="function"?
        withGuardedLRC(verifiedIndexedGridTempo(value)):
        verifiedIndexedGridTempo(value);
 }
 return null;
}
// The v6/v8 analyzers include measured onset windows, chord phrases
// and structure boundaries. Reject unknown analyzers but retain these valid
// current records rather than falling back to an unmeasured transition.
// The full real-audio index provides comparable beat/harmony measurements.
// Carry only vocal safety data from an older local decoded copy.
function withValidatedVoice(deep,local){
 if(!deep)return local||null;
 if(!local?.voiceModel||!Number.isFinite(local.duration)||
    Math.abs(local.duration-deep.duration)>=1)return deep;
 return {...deep,lastVoiceAt:local.lastVoiceAt,firstVoiceAt:local.firstVoiceAt,
  voiceModel:local.voiceModel,voiceModelVersion:local.voiceModelVersion,
  lastVoiceConfidence:local.lastVoiceConfidence,
  firstVoiceConfidence:local.firstVoiceConfidence,
  voiceIntervals:local.voiceIntervals,
  voiceScannedFrom:local.voiceScannedFrom,voiceScannedEnd:local.voiceScannedEnd};
}
function deepStatus(){
 const count=Number(deepIndex?.analyzed)||0,total=Number(deepIndex?.sourceCount)||0;
 const el=$("mixDeepStatus");
 if(el)el.textContent=total?
   "Audio reale analizzato: "+count+"/"+total+" brani. "+(djLyricBoundaries?Object.keys(djLyricBoundaries).length+" finali vocali protetti da testi sincronizzati (stime prudenti). ":"")+"I nuovi MP3 vengono elaborati progressivamente; "+(isIOS&&steMixEnabled()?"su iPhone i brani senza analisi pronta passano normalmente.":steMixEnabled()?"su PC è disponibile l’analisi locale.":"gli altri usano il controllo locale."):
   (isIOS&&steMixEnabled()?"Indice audio avanzato in preparazione. Riproduzione normale finché non è pronto.":"Indice audio avanzato in preparazione. Intanto Music Box analizza localmente le transizioni.");
}
// A large real-audio index must survive slow Safari connections and retry
// independently of the native HTML audio player's buffering.
function scheduleDeepIndexRetry(delay){
 if(deepRetryTimer!==null)return;
 deepRetryTimer=setTimeout(()=>{
  deepRetryTimer=null;
  if(!enabled)return;
  if(document.hidden){scheduleDeepIndexRetry(15000);return}
  loadDeepIndex().catch(()=>{});
 },Math.max(1000,delay));
}

let _coarseTempoWarningShown=false;
function djTempoIndexQuality(){
 if(!deepIndex?.entries)return null;
 let analyzed=0,reliableTempo=0,refinedTempo=0,trackedBeatEndpoints=0;
 const distinct=new Set();
 for(const row of Object.values(deepIndex.entries)){
  if(row?.status!=="ok"||!Number.isFinite(row.bpm))continue;
  analyzed++;
  distinct.add(Number(row.bpm).toFixed(2));
  if(Number(row.beatConfidence)>=.30)reliableTempo++;
  if(row.tempoRefined===true)refinedTempo++;
  if(Number.isFinite(row.beatAnchor)&&Number.isFinite(row.introBeat))
   trackedBeatEndpoints++;
 }
 return {analyzed,distinctBpm:distinct.size,tempoReliableAtLeast030:reliableTempo,
  temposRefinedFromTrackedBeats:refinedTempo,
  songsWithTrackedIntroOutroBeats:trackedBeatEndpoints,
  limitedResolution:analyzed>=100&&distinct.size<Math.max(15,analyzed*.04)};
}

function loadDeepIndex(force=false){
 if(offlineTransferPriority||bridge()?.offlineBusy?.())return Promise.resolve(deepIndex);
 if(deepIndexPromise)return deepIndexPromise;
 if(deepIndex&&!force)return Promise.resolve(deepIndex);
 if(!deepIndex&&!iosIndexCanLoadNow()){
  scheduleDeepIndexRetry(9000);
  return Promise.resolve(null);
 }
 if(!force&&Date.now()<deepRetryAfter)return Promise.resolve(deepIndex);
 const job=(async()=>{
  // The index is several megabytes: six seconds is not enough on mobile.
  // Revalidate cached metadata, rather than forcing another complete
  // download every fifteen minutes when nothing changed.
  const ctrl=new AbortController();
  deepTransferController=ctrl;
  // A 5.3 MB index cannot arrive in 25 seconds over a 0.1 MB/s link.
  const timeout=setTimeout(()=>ctrl.abort(),isIOS?180000:60000);
  try{
   // Generated analysis is data: a new MP3 must not wait for another Pages
   // deployment. The hourly analyzer publishes this public main-branch JSON.
   const indexUrl=force?
    "https://raw.githubusercontent.com/stefanovillaggio8-dot/music-box/main/dj-deep-analysis.json?mb-dj-refresh=1":
    "dj-deep-analysis.json?pcm=1&structure=18";
   const resp=await fetch(indexUrl,{
    cache:"no-cache",signal:ctrl.signal,
    // Same-origin worker cache otherwise returns the PREVIOUS certificate
    // index immediately, even after app update. Revalidate the same key;
    // keep its offline fallback and do not add headers to raw GitHub CORS.
    ...(!force?{headers:{"X-MusicBox-DJ-Revalidate":"1"}}:{})
   });
   if(!resp.ok)throw Error("Indice DJ non disponibile");
   const json=await resp.json();
   if(![1,2].includes(json?.version)||!json.entries||
      typeof json.entries!=="object")
    throw Error("Schema DJ non valido");
   if(deepIndex?.introExposureRevision===2&&json.introExposureRevision!==2)
    throw Error("Indice DJ precedente alle verifiche degli ingressi");
   // An unchanged index should not invalidate a valid planned mix.
   const previous=deepIndex,app=bridge();
   const now=app?.allTracks?.()?.find(t=>t.id===app.currentId?.());
   const nextId=app?.mixNext?.()?.id;
   const next=app?.allTracks?.()?.find(t=>t.id===nextId);
   const beforeNow=now?deepLookup(now):null;
   const beforeNext=next?deepLookup(next):null;
   const recent=[...new Set([...recentLibraryIds,...pendingDeepTrackIds])].map(id=>app?.allTracks?.()?.find(t=>t.id===id)).filter(Boolean);
   const beforeRecent=JSON.stringify(recent.map(t=>deepLookup(t)));
   deepIndex=json;
   if(typeof window!=="undefined")loadDJLyricBoundaries();
   if(typeof window!=="undefined")window.MusicBoxVocalStems?.load?.();
   const tempoQuality=djTempoIndexQuality();
   if(tempoQuality?.limitedResolution&&!_coarseTempoWarningShown){
    _coarseTempoWarningShown=true;
    console.warn("[Music Box DJ] Indice BPM a bassa risoluzione:",tempoQuality,
     "Il solo valore BPM non certifica un beatmatch. Serve una nuova analisi ritmica dei file reali.");
   }
   const changed=!previous||
     previous.introExposureRevision!==json.introExposureRevision||
     previous.analyzed!==json.analyzed||
     previous.sourceCount!==json.sourceCount||
     beforeRecent!==JSON.stringify(recent.map(t=>deepLookup(t)))||
     JSON.stringify(beforeNow)!==JSON.stringify(now?deepLookup(now):null)||
     JSON.stringify(beforeNext)!==JSON.stringify(next?deepLookup(next):null);
   deepLoadFailures=0;deepRetryAfter=0;
   if(deepRetryTimer!==null){
    clearTimeout(deepRetryTimer);deepRetryTimer=null;
   }
   if(enabled&&!mixing&&changed){
    // Only updated analysis can reopen candidate selection.
    plannedFor="";plan=null;
    planEpoch++;planRetryAt=0;planRetryCount=0;lastPlanMissing=false;
    shuffleGeneration++;shuffleBusy=false;
    shuffleRunFor="";shuffleRetryAt=0;shuffleAttempts=0;
   }
  }catch(error){
   if(offlineTransferPriority||bridge()?.offlineBusy?.())return deepIndex;
   deepLoadFailures++;
   const delay=Math.min(120000,15000*Math.pow(2,
    Math.min(3,deepLoadFailures-1)));
   deepRetryAfter=Date.now()+delay;
   if(!deepIndex&&enabled)scheduleDeepIndexRetry(delay+250);
  }finally{
   clearTimeout(timeout);
   if(deepTransferController===ctrl)deepTransferController=null;
   deepStatus();
  }
  return deepIndex;
 })();
 deepIndexPromise=job;
 job.finally(()=>{if(deepIndexPromise===job)deepIndexPromise=null})
    .catch(()=>{});
 return job;
}

function canSaveAnalysis(source){
 // No tokens, signed URLs, local connection credentials or cloud sessions.
 return typeof source==="string"&&source.length<1024&&
   (source.startsWith("https://raw.githubusercontent.com/stefanovillaggio8-dot/") ||
    /^songs\/[a-z0-9_-]+\.mp3$/i.test(source));
}
async function savedAnalysis(source){
 if(!canSaveAnalysis(source))return null;
 const db=await analysisDatabase();if(!db)return null;
 return new Promise(resolve=>{
  try{
   const req=db.transaction("records","readonly").objectStore("records").get(source);
   req.onsuccess=()=>{
    const item=req.result;
    if(!item||item.version!==ANALYSIS_VERSION||Date.now()-item.when>7*86400000||!item.data||
       !Number.isFinite(item.data.bpm)||!Number.isFinite(item.data.duration))
      return resolve(null);
    resolve(item.data);
   };
   req.onerror=()=>resolve(null);
  }catch(e){resolve(null)}
 });
}
async function saveAnalysis(source,data){
 if(!canSaveAnalysis(source))return;
 const db=await analysisDatabase();if(!db)return;
 try{
  const tx=db.transaction("records","readwrite");
  const store=tx.objectStore("records");
  store.put({url:source,when:Date.now(),version:ANALYSIS_VERSION,data});
  // Limit the cache by age to avoid consuming significant device storage.
  const count=store.count();
  count.onsuccess=()=>{
   let excess=Math.max(0,count.result-60);
   if(!excess)return;
   const cursor=store.index("when").openCursor();
   cursor.onsuccess=()=>{
    const item=cursor.result;
    if(!item||excess<=0)return;
    item.delete();excess--;item.continue();
   };
  };
 }catch(e){/* Quota or storage denied: in-memory analysis still works */}
}

const allowedStyles=new Set(["auto","fade","rise"]);
let style="auto",mixSeconds=6,mobileOverlayEnabled=true;

const dspModes=new Set(["auto","off","highpass","lowpass"]);
let dspMode="auto",dspStrength=55,dspBass=0,dspMid=0,dspTreble=0,dspScope="";
function loadDspScope(){
 const name=String(bridge()?.mixScope?.()||"global");
 if(name===dspScope)return;
 dspScope=name;dspMode="auto";dspStrength=55;dspBass=0;dspMid=0;dspTreble=0;
 try{
  const o=JSON.parse(localStorage.getItem("mb.mixPreset."+name)||"null");
  if(!o)return;
  if(dspModes.has(o.effect))dspMode=o.effect;
  const n=(k,min,max,def)=>Number.isFinite(Number(o[k]))?
    clamp(Number(o[k]),min,max):def;
  dspStrength=n("strength",0,100,55);
  dspBass=n("bass",-6,6,0);dspMid=n("mid",-6,6,0);dspTreble=n("treble",-6,6,0);
  if(allowedStyles.has(o.style))style=o.style;
  mixSeconds=n("seconds",3,12,mixSeconds);
 }catch(_){}
}
function saveDspScope(){
 loadDspScope();
 try{localStorage.setItem("mb.mixPreset."+dspScope,JSON.stringify({
  style,seconds:mixSeconds,effect:dspMode,strength:dspStrength,
  bass:dspBass,mid:dspMid,treble:dspTreble
 }))}catch(_){}
}
function connectMixDsp(ctx,source,gain,seconds,beatMatched,revealPoint=null,startDelay=0,softReveal=false,drumOnly=false){
 let tail=source;const nodes=[];
 const add=(type,freq,db=0)=>{
  const node=ctx.createBiquadFilter();
  node.type=type;node.frequency.value=freq;
  if(type==="peaking")node.Q.value=.8;
  if(["peaking","lowshelf","highshelf"].includes(type))node.gain.value=db;
  tail.connect(node);tail=node;nodes.push(node);return node;
 };
 try{
  if(typeof ctx.createBiquadFilter==="function"){
   if(Math.abs(dspBass)>.05)add("lowshelf",155,dspBass);
   if(Math.abs(dspMid)>.05)add("peaking",1100,dspMid);
   if(Math.abs(dspTreble)>.05)add("highshelf",4700,dspTreble);
   if(drumOnly){
    // Weak harmonic compatibility is never permission for a full-band
    // overlay. Let only the real incoming kick/bass enter under the
    // outgoing song; reveal vocals and harmonies at the actual handoff.
    const filter=add("lowpass",260);
    const t=ctx.currentTime+Math.max(0,Number(startDelay)||0);
    filter.frequency.setValueAtTime(260,t);
    // Keep the full band closed for the WHOLE outgoing song. The
    // vocal/harmonic reveal begins only after its protected natural end.
    filter.frequency.setValueAtTime(260,t+Math.max(.16,seconds-.04));
    filter.frequency.exponentialRampToValueAtTime(18000,
     t+Math.max(.34,seconds+.38));
   }
   const effect=dspMode==="auto"?(beatMatched?"highpass":softReveal?"lowpass":"off"):dspMode;
   if(effect!=="off"&&dspStrength>0){
    const filter=add(effect,400),
     t=ctx.currentTime+Math.max(0,Number(startDelay)||0),strength=dspStrength/100;
    const softLift=dspMode==="auto"&&effect==="lowpass"&&softReveal&&seconds>=1.2;
    const musicalReveal=dspMode==="auto"&&effect==="highpass"&&beatMatched&&
     Number.isFinite(revealPoint)&&revealPoint>=.3&&revealPoint<=.76&&seconds>=2.6;
    // The verified new kick gets a bass reveal; unsafe handoffs do not.
    const from=softLift?Math.max(900,4200-2800*strength):
     musicalReveal?Math.max(350,170+720*strength):
     effect==="highpass"?35+300*strength:18000-(18000-360)*strength;
    filter.frequency.setValueAtTime(from,t);
    if(musicalReveal){
     const impact=seconds*revealPoint;
     filter.frequency.setValueAtTime(from,t+Math.max(.07,impact-.13));
     filter.frequency.exponentialRampToValueAtTime(35,
      t+Math.min(seconds-.04,impact+.09));
    }else if(softLift){
     // A decayed old song can yield to the NEW music through a short
     // low-pass opening, even if the rhythms are not a beatmatched pair.
     // The sweep changes only the incoming recording, never adds audio.
     filter.frequency.setValueAtTime(from,t+.12);
     filter.frequency.exponentialRampToValueAtTime(18000,
      t+Math.max(.35,Math.min(seconds*.50,1.05)));
    }else filter.frequency.exponentialRampToValueAtTime(
      effect==="highpass"?35:18000,t+Math.max(.25,Math.min(10,seconds)));
   }
  }
  // Real-time compressors are optional on old browser implementations.
  // Keep the initial high-pass as the beat reveal (and legacy WebKit
  // contract). When peak containment is available, add only a small
  // low-end emphasis AFTER the filter sweep.
  if(typeof ctx.createDynamicsCompressor==="function"&&
     (beatMatched||dspBass>0||dspMid>0||dspTreble>0)){
   if(beatMatched&&dspMode==="auto"&&Math.abs(dspBass)<.05)
    add("lowshelf",95,2.0);
   const limiter=ctx.createDynamicsCompressor();
   limiter.threshold.value=-5;limiter.knee.value=5;
   limiter.ratio.value=4;limiter.attack.value=.004;
   limiter.release.value=.16;
   tail.connect(limiter);tail=limiter;nodes.push(limiter);
  }
  tail.connect(gain);return nodes;
 }catch(_){
  try{source.disconnect()}catch(e){}
  for(const node of nodes)try{node.disconnect()}catch(e){}
  try{source.connect(gain)}catch(e){}
  return [];
 }
}

// Confident musical joins get a defined bass-reveal on an ACTUAL incoming
// beat. Non-compatible rhythms, unknown vocals, and weak previews are not
// made louder, and synthetic kicks/swooshes are never inserted.
function djImpactBeatPoint(p,seconds){
 if(!p||p.kind!=="beat"||p.preserveTail!==true||
    !Number.isFinite(seconds)||seconds<2.7||
    p.vocalBeatUnderlay||p.subduedRhythmicUnderlay||
    p.postMusicalTailUnderlay||p.continuityFallback||
    p.measuredFinalImpact||
    !(p.vocalVerifiedBeat===true||
      p.verifiedHarmonicBridge===true&&p.quietCertified===true||
      p.strongBeatBridge===true&&p.quietCertified===true||
      p.rhythmicGridJoin===true&&p.quietCertified===true||
      p.dropReleaseBridge===true&&p.quietCertified===true))
  return null;
 const period=Number(p.beatPeriod),speed=Number(p.tempo)||1;
 if(!Number.isFinite(period)||period<.27||period>1.10||
    !Number.isFinite(p.beatAnchor)||!Number.isFinite(p.nextBeat)||
    !Number.isFinite(speed)||speed<.965||speed>1.035)return null;
 const first=Number(p.nextBeat)/speed;
 const phase=((first%period)+period)%period;
 const beat=phase+Math.max(0,Math.ceil((seconds*.45-phase)/period))*period;
 if(beat<seconds*.4||beat>seconds*.72)return null;
 return beat/seconds;
}
function djImpactEnvelope(progress,beatPoint){
 const t=clamp(progress,0,1),pivot=clamp(beatPoint,.4,.72);
 const smooth=x=>{const z=clamp(x,0,1);return z*z*(3-2*z)};
 // Equal-power focal switch centered on the measured incoming downbeat.
 const switchStart=pivot-.09,switchEnd=pivot+.075;
 const blend=t<=switchStart?.22*smooth(t/switchStart):
   t<=switchEnd?.22+.60*smooth((t-switchStart)/(switchEnd-switchStart)):
   .82+.18*smooth((t-switchEnd)/(1-switchEnd));
 return {outGain:Math.cos(blend*Math.PI/2),
   inGain:Math.sin(blend*Math.PI/2)};
}
// Compare the REAL playheads after decoder startup. Scheduling an aligned
// beat is not proof that a delayed HTMLAudioElement actually started on it.
function djBeatPhaseError(p,outgoingTime,incomingTime){
 const period=Number(p?.beatPeriod),speed=Number(p?.tempo)||1;
 if(!Number.isFinite(period)||period<.24||period>1.20||
    !Number.isFinite(speed)||speed<.94||speed>1.06||
    !Number.isFinite(p?.beatAnchor)||!Number.isFinite(p?.nextBeat)||
    !Number.isFinite(outgoingTime)||!Number.isFinite(incomingTime))
  return null;
 const outgoing=outgoingTime-p.beatAnchor;
 const incoming=(incomingTime-(Number(p.entry)||0)-p.nextBeat)/speed;
 const phase=((outgoing-incoming)%period+period)%period;
 return Math.min(phase,period-phase);
}
function djFullBeatClockError(p,outgoingTime,incomingTime){
 if(!p||![p.begin,p.entry,p.tempo,outgoingTime,incomingTime].every(Number.isFinite)||
    p.tempo<=0)return Infinity;
 return Math.abs(outgoingTime-p.begin-(incomingTime-p.entry)/p.tempo);
}
function fullBeatFeedbackRate(tempo,phaseError){
 if(!Number.isFinite(tempo)||!Number.isFinite(phaseError))return 1;
 return clamp(tempo*(1+clamp(phaseError*1.25,-.06,.06)),.90,1.10);
}
function djSoftFocusEnvelope(progress){
 // Only verified quiet tails: the next actual intro emerges early.
 return Math.sin(Math.pow(clamp(progress,0,1),.58)*Math.PI/2);
}
function djSoftRevealReady(p,seconds){
 return !!p&&p.kind==="soft"&&p.quietCertified===true&&
  Number.isFinite(seconds)&&seconds>=1.2&&
  !p.vocalBeatUnderlay&&!p.continuityFallback&&
  (p.neutralRelease===true||p.measuredPostludeBridge===true||
   p.certifiedSilentBridge===true||p.verifiedDecayAfterLyrics===true);
}

try{
 const stored=localStorage.getItem("mb.mixStyle");
 if(allowedStyles.has(stored))style=stored;
 mobileOverlayEnabled=localStorage.getItem("mb.mixIphone")!=="off";
 const secs=Number(localStorage.getItem("mb.mixSeconds"));
 if(Number.isFinite(secs)&&secs>=3&&secs<=12)mixSeconds=secs;
}catch(e){}
const KEY_NAMES=["Do","Do♯","Re","Mi♭","Mi","Fa","Fa♯","Sol","La♭","La","Si♭","Si"];
let active=null,previousId="",plan=null,plannedFor="",plannedSources=null,mixing=false,boundAudio=null;
// A user seek or Safari range seek always gets exclusive decoder/network
// priority. Planning returns after playback stabilizes, not during buffering.
let seekRecoveryUntil=0,lastSeekCancelledAt=0,lastSeekCancelledTrack="";
let planEpoch=0,planRetryAt=0,planRetryCount=0,lastPlanMissing=false;
let lastTickFailure="",lastTickFailureLoggedAt=0;
function bridge(){return window.MusicBoxBridge}

// Precomputed librosa features do not contain speech detections. Analyze
// ONLY the currently playing / queued song in the browser, never the full
// shuffle catalog. This is a separate, bounded and cancellable task.
const voiceRetry=new Map();
function voiceIsRelevant(track){
 const app=bridge();
 return track?.id!=null&&app&&
  (app.currentId?.()===track.id||app.mixNext?.()?.id===track.id);
}
// Optional speech inference is not allowed to compete with the timed mix.
function mayScanDesktopVoice(app,track){
 const audio=app?.audio?.();
 const current=app?.currentId?.()===track?.id,
       queued=app?.mixNext?.()?.id===track?.id;
 if(!track?.id||(!current&&!queued)||!audio||audio.paused||
    audio.seeking||!Number.isFinite(audio.duration)||mixing||active||
    (typeof window!=="undefined"&&window.MusicBoxRoom?.isActive()))return false;
 const remaining=audio.duration-audio.currentTime;
 if(!Number.isFinite(remaining)||remaining<(queued?85:75))return false;
 if(current)return true;
 // Decoding an entire optional next MP3 must not starve the native song.
 // Queue vocal proof only after the active player has enough headroom.
 if(audio.readyState<3)return false;
 let ahead=0;
 try{
  for(let i=0;i<audio.buffered.length;i++)
   if(audio.buffered.start(i)<=audio.currentTime+.3&&
      audio.buffered.end(i)>=audio.currentTime)
    ahead=Math.max(ahead,audio.buffered.end(i)-audio.currentTime);
 }catch(_){}
 return audio.readyState>=4||ahead>=12;
}
function scheduleDeepVoice(track,key,data){
 const app=bridge();
 const voice=window.MusicBoxVocal,net=navigator.connection||navigator.mozConnection||navigator.webkitConnection;
 if(!enabled||isIOS||!voice?.analyze||!voiceIsRelevant(track)||document.hidden||
   !mayScanDesktopVoice(app,track)||
   voiceJobs.has(key)||voiceJobs.size>=1||Date.now()<(voiceRetry.get(key)||0)||
   net?.saveData||/^(slow-)?2g$|^3g$/i.test(String(net?.effectiveType||"")))return;
 const job=(async()=>{
  // A new track receives time to start playback and plan its transition.
  await new Promise(resolve=>setTimeout(resolve,4500));
  if(!enabled||document.hidden||!mayScanDesktopVoice(bridge(),track))return;
  const abort=new AbortController(),timeout=setTimeout(()=>abort.abort(),35000);
  let context=null;
  try{
   const response=await fetch(key,{mode:"cors",cache:"force-cache",signal:abort.signal});
   const limit=isIOS?12000000:25000000;
   if(!response.ok||Number(response.headers.get("content-length")||0)>limit)return;
   let bytes;
   if(response.body?.getReader){
    const reader=response.body.getReader(),chunks=[];let length=0;
    while(true){
     const part=await reader.read();if(part.done)break;
     length+=part.value.length;
     if(length>limit){await reader.cancel();return}
     chunks.push(part.value);
    }
    bytes=new Uint8Array(length);let off=0;
    for(const part of chunks){bytes.set(part,off);off+=part.length}
   }else{
    const raw=await response.arrayBuffer();if(raw.byteLength>limit)return;
    bytes=new Uint8Array(raw);
   }
   if(document.hidden||!voiceIsRelevant(track)||
      !mayScanDesktopVoice(bridge(),track))return;
   const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
   const Live=window.AudioContext||window.webkitAudioContext;
   if(Offline)try{context=new Offline(1,1,44100)}catch(e){}
   if(!context&&Live)context=new Live();
   if(!context)return;
   const decoded=await context.decodeAudioData(bytes.buffer);
   if(Math.abs(decoded.duration-data.duration)>Math.max(5,data.duration*.045))return;
   const found=await voice.analyze(decoded,{last:data.last});
   if(!found||document.hidden||!voiceIsRelevant(track))return;
   const previous=cache.get(key);
   if(!previous||Math.abs(previous.duration-data.duration)>1)return;
   const enriched={...previous,
    lastVoiceAt:found.lastVoiceAt,firstVoiceAt:found.firstVoiceAt,
    lastVoiceConfidence:found.lastVoiceConfidence,
    firstVoiceConfidence:found.firstVoiceConfidence,
    voiceIntervals:found.voiceIntervals,
    voiceModel:found.source,voiceModelVersion:found.modelVersion,
    voiceScannedEnd:found.scannedEnd,voiceScannedFrom:found.scannedFrom};
   cache.set(key,enriched);saveAnalysis(key,enriched).catch(()=>{});
   const app=bridge(),current=app?.currentId?.()===track.id,
     next=app?.mixNext?.()?.id===track.id;
   if(voiceThreatensPlan(found,current,next,plan)&&(active||mobileActive))cancel();
   if((current||next)&&!mixing&&!active&&!mobileActive){plannedFor="";plan=null;}
   if(current)rearmShuffleAfterVocalScan(track.id);
  }catch(e){/* Optional vocal scan must never interrupt native playback */}
  finally{
   clearTimeout(timeout);
   if(context?.close)try{await context.close()}catch(e){}
   voiceRetry.set(key,Date.now()+8*60000);
   if(voiceRetry.size>40)voiceRetry.delete(voiceRetry.keys().next().value);
  }
 })();
 voiceJobs.set(key,job);
 job.finally(()=>{if(voiceJobs.get(key)===job)voiceJobs.delete(key)}).catch(()=>{});
}

function toast(m){bridge()?.toast?.(m)}
function clamp(x,a,b){return Math.max(a,Math.min(b,x))}

function spectrumAt(data,rate,at){
 const N=2048,from=Math.floor(at*rate-N/2);
 if(from<0||from+N>data.length)return null;
 const re=new Float32Array(N),im=new Float32Array(N);
 for(let i=0;i<N;i++)re[i]=data[from+i]*(.5-.5*Math.cos(2*Math.PI*i/(N-1)));
 fft(re,im);
 let total=0,logs=0,bass=0,n=0;
 const hi=Math.min(N/2,Math.ceil(5000*N/rate));
 for(let k=Math.max(2,Math.ceil(45*N/rate));k<hi;k++){
  const power=re[k]*re[k]+im[k]*im[k]+1e-16;
  total+=power;logs+=Math.log(power);n++;
  if(k*rate/N<=250)bass+=power;
 }
 if(!n||total<1e-8)return null;
 return {flat:Math.exp(logs/n)/(total/n),bass:bass/total};
}
function estimateMusicalEnd(data,rate,blocks,typical,duration,audibleEnd){
 const blockSeconds=.2,limit=Math.max(20,duration-16);
 const quiet=clamp(typical*.055,.0007,.012); // Keep truly quiet notes and vocals
 let i=blocks.length-1;
 while(i>=0&&(blocks[i]||0)<=quiet)i--;
 const quietStart=(i+1)*blockSeconds;
 let end=audibleEnd,why="silence";
 if(duration-quietStart>=1.9&&quietStart>limit)
  end=Math.min(end,quietStart+.12);
 // A rumbling, low-pitched or broadband tail with little energy is often
 // ambient noise, rather than music. Require a sustained tail.
 const samples=[];
 for(let t=Math.max(limit,.5);t<duration-.1;t+=.5){
  const pos=Math.max(0,Math.floor((t-.25)/blockSeconds));
  const nearby=blocks.slice(pos,Math.min(blocks.length,pos+3));
  const rms=nearby.length?Math.sqrt(nearby.reduce((a,x)=>a+x*x,0)/nearby.length):0;
  const spec=spectrumAt(data,rate,t);
  samples.push({t,rms,flat:spec?.flat??0,bass:spec?.bass??0});
 }
 let from=duration;
 for(let j=samples.length-1;j>=0;j--){
  const x=samples[j],silent=x.rms<=quiet;
  const noisy=x.rms<typical*.30&&x.flat>.68; // Bass and tonal fade-outs are real music
  if(!silent&&!noisy)break;
  from=x.t;
 }
 if(duration-from>=2.5&&from>limit&&from<end){
  end=Math.min(end,from+.15);why="ambience";
 }
 // Never skip a long central interlude or more than 14 seconds.
 if(end<Math.max(duration-14,duration*.55,18))
  return {end:audibleEnd,reason:"none"};
 return {end,reason:end<audibleEnd-.5?why:"silence"};
}
function weakOutro(blocks,level,duration){
 if(duration<34||level<.009)return null;
 const step=.2,cut=Math.floor((duration-7.5)/step);
 let last=-1;
 for(let i=Math.floor(Math.max(18,duration-32)/step);i<cut;i++)
  if(blocks[i]>level*.35)last=i;
 if(last<0)return null;
 const start=(last+1)*step,tail=blocks.slice(last+1);
 if(duration-start<7.5||duration-start>31||tail.length<30)return null;
 const avg=tail.reduce((a,b)=>a+b,0)/tail.length;
 if(avg>level*.09||Math.max(...tail)>level*.17)return null;
 const before=blocks.slice(Math.max(0,last-30),last+1);
 if(before.filter(v=>v>level*.33).length<before.length*.4)return null;
 return {start,fadeStart:start+2.1,end:Math.min(duration-.2,start+6)};
}
// A long near-silent *gap* near the end is different from a silent
// ending: a faint ambient outro can resume after the gap. Detect it from
// the whole song and require the later section to remain much quieter
// than the earlier music. Strong returns are always protected.
function lateOutroGap(blocks,typical,duration){
 if(duration<65||typical<.008||!Array.isArray(blocks))return null;
 const step=.2,startIndex=Math.floor(Math.max(35,duration-43)/step);
 const limit=Math.min(blocks.length,Math.floor((duration-5)/step));
 const threshold=Math.max(.00065,typical*.19);
 const runs=[];let begin=-1;
 for(let i=startIndex;i<=limit;i++){
  const quiet=i<limit&&(blocks[i]||0)<threshold;
  if(quiet&&begin<0)begin=i;
  if(!quiet&&begin>=0){
   if(i-begin>=35)runs.push({from:begin,to:i});
   begin=-1;
  }
 }
 for(const gap of runs.reverse()){
  const start=gap.from*step,quietEnd=gap.to*step;
  const before=blocks.slice(Math.max(0,gap.from-32),gap.from);
  if(before.length<18||
     before.filter(v=>v>typical*.43).length<Math.ceil(before.length*.48))continue;
  const remaining=duration-quietEnd;
  if(remaining<1.5||remaining>20)continue;
  const after=blocks.slice(gap.to);
  if(!after.length)continue;
  const sorted=after.slice().sort((a,b)=>a-b);
  const upper=sorted[Math.floor(sorted.length*.89)]||0;
  const average=after.reduce((sum,v)=>sum+v,0)/after.length;
  // Don't suppress a returned verse, drop or chorus.
  if(upper>typical*.50||average>typical*.33||
     after.filter(v=>v>typical*.44).length>after.length*.12)continue;
  const fadeStart=Math.max(0,start-1.3);
  const end=Math.min(duration-1.0,start+3.2);
  if(end-fadeStart<3.1)continue;
  return {start,quietEnd,fadeStart,end,lateMean:average/typical};
 }
 return null;
}
// Some songs go quiet for 10-25 seconds and then return briefly with
// strong audio. Record the pause as a CANDIDATE, never automatically skip it:
// its last passage is protected until karaoke/voice analysis confirms that
// the returning section has no singing to preserve.
function lateOutroBreak(blocks,typical,duration){
 if(duration<65||typical<.008||!Array.isArray(blocks))return null;
 const step=.2,from=Math.floor(Math.max(40,duration-44)/step);
 const until=Math.min(blocks.length,Math.floor((duration-4)/step));
 const threshold=Math.max(.00065,typical*.18);
 let begin=-1;const gaps=[];
 for(let i=from;i<=until;i++){
  const quiet=i<until&&(blocks[i]||0)<threshold;
  if(quiet&&begin<0)begin=i;
  else if(!quiet&&begin>=0){
   if(i-begin>=45)gaps.push({start:begin*step,quietEnd:i*step,index:begin,finish:i});
   begin=-1;
  }
 }
 for(const gap of gaps.reverse()){
  const remaining=duration-gap.quietEnd;
  if(remaining<4||remaining>13.5)continue;
  const before=blocks.slice(Math.max(0,gap.index-32),gap.index);
  if(before.length<18||
     before.filter(v=>v>typical*.44).length<before.length*.47)continue;
  const after=blocks.slice(gap.finish);
  const loud=after.filter(v=>v>typical*.44).length;
  // This is a genuine strong comeback, not the softer outro already
  // handled by lateOutroGap. Voice/lyrics must approve any skipping.
  if(loud<after.length*.33)continue;
  return {start:gap.start,quietEnd:gap.quietEnd,
    fadeStart:Math.max(0,gap.start-1.3),
    end:Math.min(duration-1,gap.start+3.2),
    resumedSeconds:remaining};
 }
 return null;
}
// Energy rhythm signature sampled on the BPM grid. We compare the last
// eight beats of A with the first eight beats of B, allowing cyclic phase
// shifts. This is a timbral/rhythmic match, not a silent-tail detector.
function beatEnergySignature(blocks,bpm,at,endAligned=false){
 if(!Array.isArray(blocks)||!(bpm>=55&&bpm<=210))return null;
 const beat=60/bpm,span=beat*8;
 const begin=endAligned?at-span:at;
 if(begin<0||begin+span>blocks.length*.2+.15)return null;
 const values=[];
 for(let i=0;i<32;i++){
  const time=begin+(i+.5)*span/32;
  const pos=Math.max(0,Math.min(blocks.length-1,Math.floor(time/.2)));
  values.push(blocks[pos]||0);
 }
 const mean=values.reduce((sum,v)=>sum+v,0)/32;
 const variance=values.reduce((sum,v)=>sum+(v-mean)**2,0)/32;
 const sd=Math.sqrt(variance);
 if(mean<.003||sd<mean*.13)return null;
 return values.map(v=>clamp((v-mean)/sd,-3,3));
}
function grooveAgreement(a,b){
 const tail=a?.outroGroove,head=b?.introGroove;
 if(!Array.isArray(tail)||!Array.isArray(head)||
    tail.length!==32||head.length!==32)return null;
 let high=-1,phase=0;
 for(let shift=0;shift<8;shift++){
  let dot=0,aa=0,bb=0;
  for(let i=0;i<32;i++){
   const x=tail[i],y=head[(i+shift)%32];
   dot+=x*y;aa+=x*x;bb+=y*y;
  }
  const corr=dot/Math.sqrt(Math.max(1e-8,aa*bb));
  if(corr>high){high=corr;phase=shift}
 }
 return {score:clamp((high+1)/2,0,1),phase,correlation:high};
}
// Find a *musical* release following the final substantial hit. This is
// deliberately different from matching the two silent ends. Never treat a
// loud closing beat, last sung phrase, or re-attack as expendable.
function findDropRelease(blocks,level,musicalEnd,duration){
 if(!Array.isArray(blocks)||!Number.isFinite(level)||level<.006||
    !Number.isFinite(musicalEnd)||musicalEnd<26)return null;
 const step=.2,lo=Math.max(0,Math.floor((musicalEnd-17)/step));
 const hi=Math.min(blocks.length-1,Math.ceil(musicalEnd/step)-1);
 let lastStrong=-1;
 const strong=Math.max(.004,level*.61);
 for(let i=lo;i<=hi;i++)if((blocks[i]||0)>=strong)lastStrong=i;
 if(lastStrong<lo)return null;
 const afterStart=lastStrong+1,releaseAt=afterStart*step+.35;
 const tail=blocks.slice(afterStart,hi+1);
 const seconds=musicalEnd-releaseAt;
 if(seconds<2.15||seconds>12||tail.length<10)return null;
 const average=x=>x.reduce((a,b)=>a+b,0)/Math.max(1,x.length);
 const third=Math.max(3,Math.floor(tail.length/3));
 const firstAvg=average(tail.slice(0,third));
 const lastAvg=average(tail.slice(-third));
 const finalAvg=average(tail.slice(-Math.min(5,tail.length)));
 const peak=Math.max(...tail),mean=average(tail);
 // A decreasing musical release is useful even if it has audible reverb.
 // Reject loud re-attacks, sustained singers and non-decreasing endings.
 if(!(firstAvg>.001&&lastAvg<=firstAvg*.59&&
      finalAvg<=level*.16&&lastAvg<=level*.24&&
      peak<=level*.70&&mean<=level*.40))return null;
 return {lastImpactAt:lastStrong*step,releaseAt,seconds,
  quietLevel:mean/Math.max(level,.001),score:Math.max(0,1-mean/level)};
}
function drivenIntro(blocks,level,first){
 if(!Array.isArray(blocks)||!Number.isFinite(level)||level<.003)return 0;
 const lo=Math.max(0,Math.floor(first/.2)),hi=Math.min(blocks.length,lo+23);
 const slice=blocks.slice(lo,hi);
 if(slice.length<8)return 0;
 const average=slice.reduce((s,x)=>s+x,0)/slice.length;
 const active=slice.filter(x=>x>=level*.28).length/slice.length;
 return clamp((average/level)*.60+active*.40,0,1);
}

function analyzeFrames(buf){
 const ch=buf.getChannelData(0),rate=buf.sampleRate,step=.025;
 // Detect energy on both stereo channels: a quiet left channel must not
 // make an audible right-channel vocal or instrumental ending disappear.
 const right=buf.numberOfChannels>1?buf.getChannelData(1):null;
 const hop=Math.max(1,Math.round(rate*step)),energy=[];
 // Analisi del segnale reale: non ci fidiamo della durata dell'MP3, che
 // può contenere molti secondi di silenzio iniziale e finale.
 for(let pos=0;pos<ch.length;pos+=hop){
  let sum=0,n=0;const end=Math.min(ch.length,pos+hop);
  for(let i=pos;i<end;i+=4){
   sum+=right?(ch[i]*ch[i]+right[i]*right[i])*.5:ch[i]*ch[i];
   n++;
  }
  energy.push(Math.sqrt(sum/Math.max(1,n)));
 }
 // Finestre da 200ms: ignorano singoli clic, transienti o fruscii isolati.
 const group=8,blocks=[];
 for(let i=0;i<energy.length;i+=group){
  let sum=0,n=0;
  for(let j=i;j<Math.min(i+group,energy.length);j++){sum+=energy[j]*energy[j];n++}
  blocks.push(Math.sqrt(sum/Math.max(1,n)));
 }
 const ordered=blocks.slice().sort((a,b)=>a-b);
 const typical=ordered[Math.floor(ordered.length*.9)]||0;
 // I finali possono contenere rumore tenue o riverbero: confronta con
 // il livello tipico del brano, senza richiedere silenzio digitale assoluto.
 const gate=clamp(typical*.075,.0015,.02);
 const activity=blocks.map(v=>v>gate);
 // Due finestre attive in tre: una pausa interna non deve chiudere il brano.
 let first=0,last=Math.max(0,blocks.length-1);
 for(let i=0;i<activity.length;i++){
  if(activity.slice(i,i+3).filter(Boolean).length>=2){first=i;break}
 }
 for(let i=activity.length-1;i>=0;i--){
  if(activity.slice(Math.max(0,i-2),i+1).filter(Boolean).length>=2){last=i;break}
 }
 const duration=buf.duration||ch.length/rate;
 // 'first' anticipa di una finestra la coppia di blocchi attivi:
 // riportala vicino all'attacco reale per non lasciare 0.3-0.5s di vuoto.
 const audibleStart=Math.max(0,(first+1)*group*step-.10);
 const signalEnd=Math.min(duration,(last+1)*group*step);
 const assessed=estimateMusicalEnd(ch,rate,blocks,typical,duration,signalEnd);
 const softOutro=weakOutro(blocks,typical,duration);
 const outroGap=lateOutroGap(blocks,typical,duration);
 const outroBreak=outroGap?null:lateOutroBreak(blocks,typical,duration);
 const audibleEnd=Math.min(signalEnd,assessed.end);
 const leading=Math.max(0,audibleStart),trailing=Math.max(0,duration-audibleEnd);
 const diff=energy.map((v,i)=>i?Math.max(0,v-energy[i-1]):0);
 let best={bpm:120,score:-Infinity};
 // Autocorrelazione delle variazioni d'energia tra 72 e 180 BPM.
 for(let lag=Math.round(60/(210*step));lag<=Math.round(60/(55*step));lag++){
  let corr=0,denom=0;
  for(let i=lag;i<diff.length;i+=2){corr+=diff[i]*diff[i-lag];denom+=diff[i]*diff[i]}
  const score=corr/(denom+1e-8);
  if(score>best.score)best={bpm:Math.round(60/(lag*step)),score};
 }
 let beatAnchor=audibleEnd,maxNovelty=0;
 let introBeat=audibleStart,introPeak=0;
 const introStart=Math.max(0,Math.round(audibleStart/step));
 const introEnd=Math.min(diff.length,introStart+Math.round(16/step));
 for(let i=introStart;i<introEnd;i++){
  if(diff[i]>introPeak){introPeak=diff[i];introBeat=i*step}
 }
 const finalStart=Math.max(0,Math.round(audibleEnd/step)-800);
 for(let i=finalStart;i<Math.min(diff.length,Math.ceil(audibleEnd/step));i++){
  if(diff[i]>maxNovelty){maxNovelty=diff[i];beatAnchor=i*step}
 }
 // Preserve the beat phase of the music BEFORE an ending pause.
 if(outroGap||outroBreak){
  const early=(outroGap||outroBreak);
  let peak=0,anchor=null;
  const lo=Math.max(0,Math.floor((early.start-7)/step));
  const hi=Math.min(diff.length-1,Math.floor((early.start-.3)/step));
  for(let i=lo;i<=hi;i++)
   if(diff[i]>peak){peak=diff[i];anchor=i*step}
  early.beatAnchor=anchor;
 }
 const introGroove=beatEnergySignature(blocks,best.bpm,audibleStart,false);
 const hasAudio=typical>.0012;
 const activeRms=blocks.filter(x=>x>gate).sort((x,y)=>x-y);
 const level=activeRms.length?
  activeRms[Math.floor(activeRms.length*.65)]:0;
 // Find the final strong beat and the release AFTER it; compare against
 // the incoming musical attack instead of pairing two empty sections.
 const dropRelease=findDropRelease(blocks,level,audibleEnd,duration);
 const grooveEdge=outroGap||outroBreak?
  Math.max(8,(outroGap||outroBreak).start):
  dropRelease?Math.max(8,dropRelease.lastImpactAt+.20):audibleEnd;
 const outroGroove=beatEnergySignature(blocks,best.bpm,grooveEdge,true);
 const beatConfidence=clamp(best.score,0,1);
 // A forceful last bar is part of the song, not a free transition slot.
 // Even perfectly matched keys should not erase a final drum fill/drop.
 const closing=blocks.slice(Math.max(0,Math.floor((audibleEnd-2.2)/.2)),
   Math.min(blocks.length,Math.ceil(audibleEnd/.2)));
 const protectedEnding=level>.006&&closing.length>=7&&
   closing.filter(x=>x>=level*.62).length>=closing.length*.36;
 // Forma d'onda compressa per il pannello delle transizioni; calcolata
 // dagli stessi frame usati per individuare i silenzi. Nessun upload.
 function waveform(from,to){
  const bars=[];
  const start=Math.max(0,from),stop=Math.min(duration,to);
  const len=Math.max(.5,stop-start);
  for(let k=0;k<48;k++){
   const left=Math.floor((start+(k/48)*len)/step);
   const right=Math.min(energy.length,Math.max(left+1,Math.ceil((start+(k+1)/48*len)/step)));
   let peak=0;
   for(let i=left;i<right;i++)peak=Math.max(peak,energy[i]||0);
   bars.push(clamp(peak/(typical||.1),0,1));
  }
  return bars;
 }
 const introWave=waveform(audibleStart,audibleStart+16);
 const outroWave=waveform(audibleEnd-16,audibleEnd);
 // Finestra di 1s nei secondi conclusivi: una valle d'energia facilita
 // un incrocio di battute senza troncare un ritornello.
 const tailEnergy=[];
 for(let t=Math.max(0,audibleEnd-17);t<audibleEnd;t+=1){
  const firstIndex=Math.max(0,Math.floor(t/step));
  const lastIndex=Math.min(energy.length,firstIndex+Math.round(1/step));
  let e=0;
  for(let i=firstIndex;i<lastIndex;i++)e+=energy[i]*energy[i];
  tailEnergy.push({at:t,energy:Math.sqrt(e/Math.max(1,lastIndex-firstIndex))});
 }
 // Non sovrapporre due ritornelli: l'automix accetta il beatmatch soltanto
 // quando gli ultimi secondi si sono davvero abbassati di intensità.
 const tailSlice=tailEnergy.filter(p=>p.at>=audibleEnd-3.5);
 const tailLevel=tailSlice.length?tailSlice.reduce((sum,p)=>sum+p.energy,0)/tailSlice.length:level;
 const quietTail=hasAudio&&level>.0012&&tailSlice.length>=2&&tailLevel<level*.72;
 // Conservative phrase-safe cue: only after the last high-energy event.
 // Audio energy cannot prove there are no vocals; uncertain endings play on.
 let safeOutroAt=null;
 if(hasAudio&&level>.004){
  const blockSeconds=group*step;
  const from=Math.max(0,Math.floor((audibleEnd-16)/blockSeconds));
  const to=Math.min(blocks.length-1,Math.ceil(audibleEnd/blockSeconds)-1);
  const strong=Math.max(gate*1.5,level*.52);
  let lastStrong=-1;
  for(let j=from;j<=to;j++)if(blocks[j]>=strong)lastStrong=j;
  if(lastStrong>=from){
   const start=(lastStrong+1)*blockSeconds;
   const tail=blocks.slice(lastStrong+1,to+1);
   const seconds=audibleEnd-start;
   const average=tail.reduce((sum,v)=>sum+v,0)/Math.max(1,tail.length);
   const maximum=tail.reduce((max,v)=>Math.max(max,v),0);
   if(seconds>=2.8&&seconds<=12&&tail.length>=10&&
      maximum<=level*.52&&average<=level*.30)
    safeOutroAt=Math.max(0,start-.05);
  }
 }
 // Only skip initial silence verified at an extremely low signal level.
 const introBlocks=blocks.slice(0,Math.max(0,Math.floor(audibleStart/(group*step))));
 const safeIntroAt=hasAudio&&audibleStart>=.85&&introBlocks.length>=4&&
  introBlocks.every(v=>v<=Math.max(.0007,typical*.018))?
   Math.max(0,audibleStart-.12):0;
 // The incoming opening must be MUSICAL at the actual playback entry:
 // only confirmed digital silence may be skipped. A quiet ambient intro
 // preceding the first beat is not a compatible beat-mix attack.
 const introDrive=drivenIntro(blocks,level,safeIntroAt||0);
 // Final attack is a tentative note position, never a reason to cut speech.
 let lastNoteAt=null;
 const onsetFrom=Math.max(1,Math.ceil((audibleEnd-2.3)/step));
 const onsetUntil=Math.min(diff.length-2,Math.floor((audibleEnd-.38)/step));
 const threshold=Math.max(.0015,level*.045);
 for(let i=onsetFrom;i<=onsetUntil;i++)
  if(diff[i]>threshold&&energy[i]>gate*.85&&
     diff[i]>=Math.max(diff[i-1]||0,diff[i+1]||0))
   lastNoteAt=i*step;
 const silentTail=blocks.slice(Math.ceil(audibleEnd/(group*step)));
 const verifiedSilence=hasAudio&&trailing>=1.65&&silentTail.length>=7&&
  silentTail.every(v=>v<=Math.max(.0009,typical*.025));
 return {bpm:best.bpm,beatConfidence,introBeat,tailEnergy,introWave,outroWave,level,quietTail,
  outroReason:assessed.reason,safeOutroAt,safeIntroAt,lastNoteAt,protectedEnding,softOutro,outroGap,outroBreak,dropRelease,introDrive,introGroove,outroGroove,
  first:hasAudio?audibleStart:0,
  last:hasAudio?audibleEnd:duration,beatAnchor,peak:ordered.at(-1)||0,
  trailing:hasAudio?trailing:0,leading:hasAudio?leading:0,
  confidentTail:verifiedSilence&&audibleEnd>Math.max(20,duration*.55)};
}
function fft(re,im){
 const n=re.length;
 for(let i=1,j=0;i<n;i++){
  let bit=n>>1;for(;j&bit;bit>>=1)j^=bit;j^=bit;
  if(i<j){[re[i],re[j]]=[re[j],re[i]];[im[i],im[j]]=[im[j],im[i]]}
 }
 for(let len=2;len<=n;len<<=1){
  const a=-2*Math.PI/len,wr=Math.cos(a),wi=Math.sin(a);
  for(let i=0;i<n;i+=len){
   let ur=1,ui=0;
   for(let j=0;j<len/2;j++){
    const ar=re[i+j],ai=im[i+j];
    const br=re[i+j+len/2]*ur-im[i+j+len/2]*ui;
    const bi=re[i+j+len/2]*ui+im[i+j+len/2]*ur;
    re[i+j]=ar+br;im[i+j]=ai+bi;re[i+j+len/2]=ar-br;im[i+j+len/2]=ai-bi;
    const nr=ur*wr-ui*wi;ui=ur*wi+ui*wr;ur=nr;
   }
  }
 }
}
function chroma(buf,from=0,to=buf.duration,tonalOnly=false){
 const data=buf.getChannelData(0),rate=buf.sampleRate,
  right=buf.numberOfChannels>1?buf.getChannelData(1):null,
  N=tonalOnly&&!isIOS?8192:4096,hist=new Float64Array(12);
 if(data.length<N)return [...hist];
 const duration=buf.duration;
 const rangeStart=clamp(Number(from)||0,0,Math.max(0,duration-N/rate));
 const rangeEnd=clamp(Number(to)||duration,rangeStart+N/rate,duration);
 // Fewer windows on iPhone: enough for harmonic ranking, less CPU/RAM.
 const windows=tonalOnly?(isIOS?8:12):(isIOS?12:24);
 for(let w=0;w<windows;w++){
  const second=clamp(rangeStart+(w+.5)/windows*(rangeEnd-rangeStart),
   rangeStart,Math.max(rangeStart,rangeEnd-N/rate));
  const start=Math.floor(second*rate),re=new Float32Array(N),im=new Float32Array(N);
  for(let i=0;i<N;i++){
   const sample=right?(data[start+i]+right[start+i])*.5:data[start+i];
   re[i]=sample*(.5-.5*Math.cos(2*Math.PI*i/(N-1)));
  }
  fft(re,im);
  for(let bin=Math.ceil(80*N/rate);bin<Math.min(N/2,Math.floor(1600*N/rate));bin++){
   const freq=bin*rate/N, midi=69+12*Math.log2(freq/440);
   const pitch=((Math.round(midi)%12)+12)%12;
   const mag=Math.hypot(re[bin],im[bin]);
   if(tonalOnly){
    // Ignore broad-band percussion/noise: a pitched spectral peak should
    // stand above its neighbors, not just have some energy in each bin.
    if(bin<=2||bin>=N/2-2)continue;
    const before=Math.hypot(re[bin-1],im[bin-1]);
    const after=Math.hypot(re[bin+1],im[bin+1]);
    if(mag<before*.94||mag<after*.94)continue;
   }
   hist[pitch]+=Math.sqrt(mag)*(tonalOnly?Math.pow(180/freq,.10):1);
  }
 }
 const total=hist.reduce((a,b)=>a+b,0)||1;
 return [...hist].map(v=>v/total);
}
// Consecutive harmonic snapshots near the genuine first/last audible
// notes. Average track keys cannot prove two phrases fit musically.
function harmonicTimeline(buf,first,last,fromEnd){
 if(!buf||last-first<3)return [];
 const offsets=isIOS?[.65,1.85,3.15,4.55]:[.65,1.65,2.65,3.65,4.65,5.65];
 const timeline=[];
 for(const offset of offsets){
  const center=fromEnd?last-offset:first+offset;
  if(center-.60<first||center+.60>last)continue;
  timeline.push({offset,notes:chroma(buf,center-.60,center+.60,true)});
 }
 return timeline;
}
function compatibility(a,b){
 if(!a?.chroma||!b?.chroma)return 0;
 let dot=0,aa=0,bb=0;
 for(let i=0;i<12;i++){dot+=a.chroma[i]*b.chroma[i];aa+=a.chroma[i]**2;bb+=b.chroma[i]**2}
 return dot/Math.sqrt((aa||1)*(bb||1));
}

 // The index already contains the measurements. On iPhone, load ONLY
 // an MP3 intro byte range for an optional WebAudio overlap, never a full song.
 async function decodeMobileIntroRange(source,key,deep,epoch){
 if(offlineTransferPriority||!mobileDJMayWork()||document.hidden||epoch!==djPlaybackEpoch)return null;
 if(Date.now()<(mobileClipRetryAt.get(key)||0))return null;
 const ctrl=new AbortController();djFetchControllers.add(ctrl);
 const timer=setTimeout(()=>ctrl.abort(),55000);
 const stale=()=>offlineTransferPriority||ctrl.signal.aborted||
  epoch!==djPlaybackEpoch||document.hidden;
 async function readLimited(response,limit){
  if(!response.ok)throw Error("HTTP "+response.status);
  if(Number(response.headers.get("content-length")||0)>limit)
   throw Error("File troppo grande per il mix");
  if(response.body?.getReader){
   const reader=response.body.getReader(),parts=[];let total=0;
   try{
    while(true){
     const {done,value}=await reader.read();if(done)break;
     if(stale())throw Error("Operazione annullata");
     total+=value.byteLength;
     if(total>limit)throw Error("Limite memoria anteprima raggiunto");
     parts.push(value);
    }
   }catch(err){try{await reader.cancel()}catch(_){}throw err}
   const bytes=new Uint8Array(total);let off=0;
   for(const p of parts){bytes.set(p,off);off+=p.byteLength}
   return bytes.buffer;
  }
  const buf=await response.arrayBuffer();
  if(buf.byteLength>limit)throw Error("Limite memoria anteprima raggiunto");
  return buf;
 }
 // If a server ignores Range and streams a large HTTP 200, consume ONLY
 // the intro prefix and cancel the remaining 10+ MB. Safari may still decode
 // these complete MP3 frames for its bounded WebAudio overlap.
 async function readPrefix(response,limit){
  if(!response.body?.getReader)
   throw Error("Il server non supporta anteprime MP3 in streaming");
  const reader=response.body.getReader(),parts=[];let got=0;
  try{
   while(got<limit){
    const {done,value}=await reader.read();if(done)break;
    if(stale())throw Error("Anteprima annullata");
    const remaining=limit-got;
    const part=value.byteLength>remaining?value.subarray(0,remaining):value;
    parts.push(part);got+=part.byteLength;
   }
  }finally{try{await reader.cancel()}catch(_){}}
  const bytes=new Uint8Array(got);let off=0;
  for(const part of parts){bytes.set(part,off);off+=part.byteLength}
  return bytes.buffer;
 }
 async function clipFromBytes(bytes,complete){
  if(stale()||bytes.byteLength<16384)return null;
  const Offline=window.OfflineAudioContext||window.webkitOfflineAudioContext;
  let ctx=null;
  try{if(Offline)ctx=new Offline(1,1,44100)}catch(_){}
  // Some Safari versions cannot construct an offline audio decoder.
  // Reuse only an already unlocked DJ context, never the native media path.
  if(!ctx)ctx=bridge()?.mixRunningContext?.();
  if(!ctx||typeof ctx.decodeAudioData!=="function")
   throw Error("Decodifica Web Audio non disponibile");
  const decoded=await ctx.decodeAudioData(bytes.slice(0));
  if(stale())return null;
  if(complete&&Math.abs(decoded.duration-deep.duration)>1.5)
   throw Error("MP3 diverso dall'analisi musicale");
  rememberMobileClip(key,decoded,deep);
  if(!mobileIntroClips.has(key))throw Error("Introduzione MP3 non decodificabile");
  const merged=withValidatedVoice(deep,cache.get(key));
  cache.set(key,merged);
  mobileClipRetryAt.delete(key);mobileClipFailure=null;
  return merged;
 }
 try{
  mobileClipMetrics.ranges++;
  const response=await fetch(source,{mode:"cors",cache:"no-store",
   signal:ctrl.signal,headers:{"Range":"bytes=0-786431"}});
  if(stale())return null;
  if(response.status!==206&&response.status!==200)
   throw Error("Anteprima MP3 non disponibile: HTTP "+response.status);
  const complete=response.status===200,cr=response.headers.get("content-range")||"";
  if(!complete&&cr&&!/^bytes\s+0-\d+\/\d+$/i.test(cr))
   throw Error("Intervallo MP3 non valido");
  const advertised=Number(response.headers.get("content-length")||0);
  if(complete&&advertised>7*1024*1024){
   const first=await readPrefix(response,2*1024*1024);
   if(stale())return null;
   try{
    const result=await clipFromBytes(first,false);
    if(result){mobileClipMetrics.successes++;
     mobileClipMetrics.method="HTTP 200 · solo intro";return result;}
   }catch(_){/* Incomplete MP3 frames fail on some Safari releases */ }
   if(advertised>12*1024*1024){
    mobileClipFailure={source:key,reason:"MP3 troppo grande per il mix"};
    mobileClipRetryAt.set(key,Date.now()+90000);
    return null;
   }
   // The 2MB prefix was consumed. Continue to the bounded complete-file path.
  }else{
   const bytes=await readLimited(response,complete?12*1024*1024:786432);
   if(stale())return null;
   if(complete){
    mobileClipMetrics.fullFetches++;
    const result=await clipFromBytes(bytes,true);
    if(result){mobileClipMetrics.successes++;mobileClipMetrics.method="HTTP 200";}
    return result;
   }
   try{
    const result=await clipFromBytes(bytes,false);
    if(result){mobileClipMetrics.successes++;mobileClipMetrics.method="HTTP 206";return result;}
   }catch(_){/* Safari can reject a valid but incomplete MP3 */ }
  }
  if(stale())return null;
  // Safari sometimes needs more complete MP3 frames before decodeAudioData
  // can decode a partial response. Try a bounded 2 MB header/intro first
  // (rather than fetching a whole 7 MB song into iPhone RAM).
  try{
   const wider=await fetch(source,{mode:"cors",cache:"force-cache",
    signal:ctrl.signal,headers:{"Range":"bytes=0-2097151"}});
   if(wider.status===206){
    const widerBytes=await readLimited(wider,2097152);
    if(stale())return null;
    const decoded=await clipFromBytes(widerBytes,false);
    if(decoded){mobileClipMetrics.successes++;
     mobileClipMetrics.method="HTTP 206 · intro estesa";return decoded;}
   }else if(wider.status===200&&
     Number(wider.headers.get("content-length")||0)<=12*1024*1024){
    // The service worker may return an already-complete cached response.
    // Avoid issuing an unnecessary third download.
    const fullBytes=await readLimited(wider,12*1024*1024);
    if(stale())return null;
    const decoded=await clipFromBytes(fullBytes,true);
    if(decoded){mobileClipMetrics.successes++;
     mobileClipMetrics.method="HTTP 200 · cache completa";return decoded;}
   }
  }catch(_){if(stale())return null}
  if(stale())return null;
  // The complete-file fallback is allowed only while the current native
  // song has adequate buffered audio; it must never stall playback.
  const playing=bridge()?.audio?.();
  let ahead=0;
  try{for(let i=0;i<playing.buffered.length;i++)
   if(playing.buffered.start(i)<=playing.currentTime+.5&&
      playing.buffered.end(i)>=playing.currentTime)
    ahead=Math.max(ahead,playing.buffered.end(i)-playing.currentTime)
  }catch(_){}
  const conn=navigator.connection||navigator.webkitConnection;
  if(!playing||playing.paused||playing.seeking||playing.readyState<2||
     (playing.readyState<4&&ahead<12)||conn?.saveData||
     /^(slow-)?2g$|^3g$/i.test(String(conn?.effectiveType||""))){
   mobileClipRetryAt.set(key,Date.now()+18000);
   mobileClipFailure={source:key,reason:"Attendo più audio già caricato"};
   return null;
  }
  // Reuse a complete MP3 saved offline before issuing another full
  // network fetch. Never store partial fragments into the offline cache.
  try{
   const existing=typeof caches!=="undefined"?
    await caches.match(source,{ignoreSearch:true}):null;
   if(existing?.status===200){
    const len=Number(existing.headers.get("content-length")||0);
    if(len>=16384&&len<=12*1024*1024){
     const local=await readLimited(existing,12*1024*1024);
     const decoded=await clipFromBytes(local,true);
     if(decoded){
      mobileClipMetrics.successes++;
      mobileClipMetrics.method="MP3 offline già salvato";return decoded;
     }
    }
   }
  }catch(_){if(stale())return null}
  if(stale())return null;
  mobileClipMetrics.fullFetches++;
  const full=await fetch(source,{mode:"cors",cache:"force-cache",signal:ctrl.signal});
  if(full.status!==200)throw Error("MP3 completo non disponibile");
  const completeBytes=await readLimited(full,12*1024*1024);
  const result=await clipFromBytes(completeBytes,true);
  if(result){mobileClipMetrics.successes++;mobileClipMetrics.method="MP3 completo";}
  return result;
 }catch(e){
  if(stale())return null;
  const reason=String(e?.message||e||"Decodifica non disponibile");
  mobileClipFailure={source:key,reason};
  // Stop Safari from redownloading the same undecodable MP3 every 650 ms.
  mobileClipRetryAt.set(key,Date.now()+25000);
  mobileClipMetrics.errors++;mobileClipMetrics.lastError=reason;
  return null;
 }finally{clearTimeout(timer);djFetchControllers.delete(ctrl)}
}
async function decode(track,needClip=false){
 if(!enabled||!track)return null;
 const epoch=djPlaybackEpoch;
 const source=bridge()?.mixUrl?.(track)||track.url;
 if(!source||/^(javascript:|data:)/i.test(source))return null;
 const key=String(source);
 if(Date.now()<(unavailableAnalysis.get(key)||0))return null;
 // Never decode a full MP3 or download the giant index just to play an
 // optional Safari intro. The native song is always highest priority.
 if(isIOS&&needClip&&!deepIndex)return null;
 if(isIOS&&!steMixEnabled()&&!needClip&&bridge()?.audio?.()&&!bridge().audio().paused){
  const measured=deepLookup(track)||cache.get(key);
  if(measured)return measured;
  // Only genuinely new, unindexed tracks may be examined while music
  // is playing. Earlier code returned null for ALL of them on iPhone.
  // Do not steal bandwidth from the player when it is barely buffered.
  const playing=bridge().audio(),remaining=playing.duration-playing.currentTime;
  let ahead=0;
  try{for(let i=0;i<playing.buffered.length;i++)
   if(playing.buffered.start(i)<=playing.currentTime+.5&&
      playing.buffered.end(i)>=playing.currentTime)
    ahead=Math.max(ahead,playing.buffered.end(i)-playing.currentTime)
  }catch(_){}
  const added=Number(track.aggiunto)||Date.parse(track.aggiunto)||0;
  const recent=recentLibraryIds.includes(track.id)||
    (added>0&&Date.now()-added<30*86400000);
  if(!recent||!mobileDJMayWork()||document.hidden||
     !Number.isFinite(remaining)||remaining<40||ahead<7)return null;
 }
 if(!deepIndex)await loadDeepIndex();
 const deep=deepLookup(track);
 if(isIOS&&needClip){
  if(!deep||Date.now()<(mobileClipRetryAt.get(key)||0))return null;
  if(mobileIntroClips.has(key))return cache.get(key)||deep;
  if(pending.has(key))return pending.get(key);
  const job=(mobileDecodeQueue=mobileDecodeQueue.catch(()=>{}).then(()=>
    decodeMobileIntroRange(source,key,deep,epoch)));
  pending.set(key,job);
  try{return await job}finally{if(pending.get(key)===job)pending.delete(key)}
 }
 if(deep&&(!needClip||mobileIntroClips.has(key))){
  const current=cache.get(key);
  // A local vocal scan can be valid even when its BPM estimate is stale.
  const stored=current?.voiceModel?current:await savedAnalysis(key);
  const merged=withValidatedVoice(deep,stored);
  cache.set(key,merged);
  if(!merged.voiceModel)scheduleDeepVoice(track,key,merged);
  return merged;
 }
 if(cache.has(key)&&(!needClip||mobileIntroClips.has(key)))return cache.get(key);
 if(pending.has(key))return pending.get(key);
 const saved=await savedAnalysis(key);
 if(saved&&(!needClip||mobileIntroClips.has(key))){cache.set(key,saved);return saved}
 // A second caller may have begun the same analysis while IndexedDB loaded.
 if(cache.has(key)&&(!needClip||mobileIntroClips.has(key)))return cache.get(key);
 if(pending.has(key))return pending.get(key);
 // All whole-track analysis is desktop-only. This also covers the
 // manual suggestion panel and shuffle, not just automatic transitions.
 // Safari may still use the bounded intro range above for a certified cue.
 if(isIOS&&steMixEnabled())return null;
 // Offline/saved analyses still work in data-saving mode. Only network
 // downloads are suppressed.
 const connection=navigator.connection||navigator.mozConnection||navigator.webkitConnection;
 if(connection?.saveData||/^(slow-)?2g$|^3g$/i.test(String(connection?.effectiveType||"")))
   return null;
 const operation=async()=>{
  if(isIOS&&(!mobileDJMayWork()||epoch!==djPlaybackEpoch))
   return STALE_MOBILE_PREVIEW;
  const controller=new AbortController();
  djFetchControllers.add(controller);
  const timeout=setTimeout(()=>controller.abort(),isIOS?25000:22000);
  try{
   const response=await fetch(source,{mode:"cors",cache:"force-cache",signal:controller.signal});
   // 6.5MB escludeva molti MP3 su iPhone: mancava l'analisi delle code mute.
   const maxBytes=isIOS?12000000:25000000;
   if(!response.ok||Number(response.headers.get("content-length")||0)>maxBytes)return null;
   let bytes;
   if(response.body&&response.body.getReader){
    const reader=response.body.getReader(),parts=[];let total=0;
    while(true){
     const {done,value}=await reader.read();if(done)break;
     total+=value.length;
     if(total>maxBytes){await reader.cancel();return null}
     parts.push(value);
    }
    bytes=new Uint8Array(total);let offset=0;
    for(const p of parts){bytes.set(p,offset);offset+=p.length}
   }else{
    const ab=await response.arrayBuffer();if(ab.byteLength>maxBytes)return null;
    bytes=new Uint8Array(ab);
   }
   if(isIOS&&(epoch!==djPlaybackEpoch||controller.signal.aborted||
      document.hidden))return STALE_MOBILE_PREVIEW;
   // OfflineAudioContext decodes without opening a second playback session.
   // The old live AudioContext could disturb MediaSession on iOS and fail
   // when Safari suspends output audio contexts.
   const OfflineContext=window.OfflineAudioContext||window.webkitOfflineAudioContext;
   const AudioContext=window.AudioContext||window.webkitAudioContext;
   let ctx=null;
   if(isIOS&&OfflineContext)try{ctx=new OfflineContext(1,1,44100)}catch(e){}
   if(!ctx&&AudioContext)ctx=new AudioContext();
   if(!ctx)return null;
   try{
    const decoded=await ctx.decodeAudioData(bytes.buffer.slice(0));
    if(isIOS&&(epoch!==djPlaybackEpoch||document.hidden))
     return STALE_MOBILE_PREVIEW;
    if(decoded.duration<35)return null;
    // Already-indexed audio needs only the short intro preview on Safari:
    // skip costly FFT/chroma and whole-song vocal model.
    if(isIOS&&deep&&Math.abs(decoded.duration-deep.duration)<1.5){
     if(needClip)rememberMobileClip(key,decoded,deep);
     const fast=withValidatedVoice(deep,cache.get(key));
     cache.set(key,fast);return fast;
    }
    const frame=analyzeFrames(decoded);
    const harmonies=chroma(decoded);
     const tonal=chroma(decoded,0,decoded.duration,true);
    const expected=Number(track.spotifyDurationMs||0)/1000||
     Number(track.expectedDurationSec||0);
    const durationMismatch=expected>20&&
     Math.abs(decoded.duration-expected)>Math.max(7,expected*.07);
    const earlyBoundary=frame.outroGap||frame.outroBreak;
    const outroFrom=earlyBoundary?Math.max(0,earlyBoundary.start-10):
     Math.max(0,(frame.dropRelease?.lastImpactAt??frame.last)-10);
    const introTo=Math.min(decoded.duration,Math.max(9,frame.first+12));
    const firstSound=Math.max(0,frame.first);
    const lastSound=earlyBoundary?Math.max(2,earlyBoundary.start-.18):
     frame.dropRelease?Math.max(2,frame.dropRelease.lastImpactAt+.20):
     Math.min(decoded.duration,frame.last);
    const result={...frame,chroma:harmonies,
     introChroma:chroma(decoded,0,introTo),
     outroChroma:chroma(decoded,outroFrom,lastSound),
     introNotes:chroma(decoded,firstSound,Math.min(decoded.duration,firstSound+5)),
     outroNotes:chroma(decoded,Math.max(0,lastSound-5),lastSound),
     // 2-second boundary notes (including the final sung pitch) are
     // more decisive than the overall song key.
     introAttackNotes:chroma(decoded,firstSound,Math.min(decoded.duration,firstSound+2.3)),
     introPhraseNotes:chroma(decoded,firstSound,Math.min(decoded.duration,firstSound+6)),
     outroFinalNotes:chroma(decoded,Math.max(0,lastSound-2.5),lastSound),
     outroPhraseNotes:chroma(decoded,Math.max(0,lastSound-7),Math.max(0,lastSound-2)),
     introTimeline:harmonicTimeline(decoded,firstSound,Math.min(decoded.duration,firstSound+9),false),
     outroTimeline:harmonicTimeline(decoded,Math.max(0,lastSound-9),lastSound,true),
     duration:decoded.duration,durationMismatch,
      camelot:/^(?:[1-9]|1[0-2])[AB]$/.test(String(track.camelot||track.camelotKey||"").toUpperCase())?
       {code:String(track.camelot||track.camelotKey).toUpperCase(),confidence:1}:
       (camelotEstimate(tonal)||camelotEstimate(harmonies))};
    // Keep the NEXT intro, not every analyzed shuffle candidate in RAM.
     if(isIOS&&!document.hidden&&(needClip||bridge()?.mixNext?.()?.id===track.id))
      rememberMobileClip(key,decoded,frame);
    cache.set(key,result);
    saveAnalysis(key,result).catch(()=>{});
    // Analyze singing and speech separately without delaying the native
    // playback or blocking the next-track preload on iPhone.
    const voice=window.MusicBoxVocal;
    if(!isIOS&&voice?.analyze&&mayScanDesktopVoice(bridge(),track)&&
       voiceJobs.size===0&&!voiceJobs.has(key)&&!document.hidden){
     let job=null;
     job=Promise.resolve().then(async()=>{
      await new Promise(resolve=>setTimeout(resolve,4500));
      if(!enabled||document.hidden||!mayScanDesktopVoice(bridge(),track))return null;
      return voice.analyze(decoded,frame);
     })
      .then(v=>{
       if(!v||cache.get(key)!==result)return;
       Object.assign(result,{lastVoiceAt:v.lastVoiceAt,
        firstVoiceAt:v.firstVoiceAt,voiceModel:v.source,
        voiceModelVersion:v.modelVersion,voiceIntervals:v.voiceIntervals,
        firstVoiceConfidence:v.firstVoiceConfidence,
        lastVoiceConfidence:v.lastVoiceConfidence,
        voiceScannedEnd:v.scannedEnd,voiceScannedFrom:v.scannedFrom});
       saveAnalysis(key,result).catch(()=>{});
       const app=bridge();
       if(app?.currentId()===track.id||
          app?.mixNext?.()?.id===track.id){
        // A singing classifier often finds vocals anywhere in a song.
        // Only vocals NEAR THE MIX POINT can invalidate an active blend.
        // v6.519 cancelled on *any* vocal detection, even 60s earlier.
        const currentTrack=app.currentId()===track.id;
        const nextTrack=app.mixNext?.()?.id===track.id;
        if(voiceThreatensPlan(v,currentTrack,nextTrack,plan)&&
           (active||mobileActive))cancel();
        // Never restart the planning loop during an already running
        // handoff or change the player based on non-dangerous vocals.
        if(!mixing&&!active&&!mobileActive){
         plannedFor="";plan=null;
        }
        if(currentTrack)rearmShuffleAfterVocalScan(track.id);
       }
      }).catch(()=>{}).finally(()=>{if(voiceJobs.get(key)===job)voiceJobs.delete(key)});
     voiceJobs.set(key,job);
    }
    if(cache.size>8)cache.delete(cache.keys().next().value);
    return result;
   }finally{if(typeof ctx.close==="function")await ctx.close().catch(()=>{})}
  }catch(e){return controller.signal.aborted&&isIOS?
    STALE_MOBILE_PREVIEW:null}
  finally{clearTimeout(timeout);djFetchControllers.delete(controller)}
 };
 const job=isIOS?(mobileDecodeQueue=mobileDecodeQueue.catch(()=>{}).then(()=>{
  // The queue may change while Safari decodes another long MP3.
  // Don't waste the next decode slot on an obsolete intro.
  if(needClip&&bridge()?.mixNext?.()?.id!==track.id)
   return STALE_MOBILE_PREVIEW;
  return operation();
 })):operation();
 pending.set(key,job);
 try{
  const data=await job;
  if(data===STALE_MOBILE_PREVIEW)return null; // Not a broken MP3.
  if(!data){
   unavailableAnalysis.set(key,Date.now()+300000);
   if(unavailableAnalysis.size>64)
    unavailableAnalysis.delete(unavailableAnalysis.keys().next().value);
  }else unavailableAnalysis.delete(key);
  return data;
 }finally{pending.delete(key)}
}

// Singing is common in music; only a vocal overlapping the specific
// transition window can invalidate an already audible mix.
function voiceThreatensPlan(voice,isCurrent,isNext,currentPlan){
 if(!currentPlan)return false;
 if(currentPlan.nativeTailFullBeat===true){
  return Boolean(isNext&&Number.isFinite(voice?.firstVoiceAt)&&
   (voice.firstVoiceAt-(Number(currentPlan.entry)||0))/
    Math.max(1,Number(currentPlan.tempo)||1)<currentPlan.fade+.65);
 }
 if(currentPlan.vocalBeatUnderlay===true){
  return Boolean(
   isCurrent&&Number.isFinite(voice?.lastVoiceAt)&&
    voice.lastVoiceAt>currentPlan.vocalEndAt+.20||
   isNext&&Number.isFinite(voice?.firstVoiceAt)&&
    (voice.firstVoiceAt-(Number(currentPlan.entry)||0))/
     Math.max(1,Number(currentPlan.tempo)||1)<currentPlan.fade+.55);
 }
 return Boolean(
  (isCurrent&&Number.isFinite(voice?.lastVoiceAt)&&
   Number.isFinite(currentPlan.begin)&&voice.lastVoiceAt>=currentPlan.begin-5)||
  (isNext&&Number.isFinite(voice?.firstVoiceAt)&&voice.firstVoiceAt<7)
 );
}

// Read lightweight saved analysis first, without waiting for a whole MP3 to
// be decoded again just to build a small iPhone playback preview.
// An already analyzed track needs no network round trip after a seek.
// Build its first safe cue from source-specific measurements. Optional vocal
// scanning and decoding can refine the plan without blocking playback.
function alreadyMeasuredAnalysis(track,app){
 if(!track)return null;
 const source=app?.mixUrl?.(track)||track.url;
 const local=source?cache.get(String(source)):null;
 return withValidatedVoice(deepLookup(track),local);
}
async function cachedMobileAnalysis(track){
 const source=bridge()?.mixUrl?.(track)||track?.url;
 if(!source)return null;
 const key=String(source);
 const deep=deepLookup(track);
 if(deep){
  const merged=withValidatedVoice(deep,cache.get(key));
  cache.set(key,merged);
  if(!merged.voiceModel)scheduleDeepVoice(track,key,merged);
  return merged;
 }
 if(cache.has(key))return cache.get(key);
 const stored=await savedAnalysis(key);
 if(stored){cache.set(key,stored);return stored}
 return null;
}
function hasReliableHarmony(ch){
 if(!Array.isArray(ch)||ch.length!==12)return false;
 const v=ch.slice().sort((a,b)=>b-a);
 // A continuous hum or a single sustained pitch is not evidence that
 // two arrangements harmonize. Require more than one meaningful tone.
 return v[0]>=.117&&v[0]<.64&&v[1]>=.105&&
  v.slice(0,4).reduce((a,b)=>a+b,0)>=.435;
}
function focusedChroma(ch){
 const floor=1/12*.82;
 return ch.map(value=>Math.max(0,value-floor));
}
function focusedCompatibility(a,b){
 return compatibility({chroma:focusedChroma(a)},{chroma:focusedChroma(b)});
}
// Compare the actual chord sequence at synchronized points of the blend.
// One common note in two averaged spectra is NOT enough for a transition.
function bestHarmonicAlignment(a,b){
 const tail=a?.outroTimeline,head=b?.introTimeline;
 if(!Array.isArray(tail)||!Array.isArray(head)||
    tail.length<3||head.length<3)return null;
 const closest=(items,offset)=>{
  let best=null,dist=Infinity;
  for(const x of items){const d=Math.abs(x.offset-offset);if(d<dist){best=x;dist=d}}
  return dist<=.92?best?.notes:null;
 };
 let best=null;
 for(const fade of [2.4,3.1,3.8,4.5,5.2]){
  const checks=[];
  for(const fraction of [.22,.50,.78]){
   const old=closest(tail,fade*(1-fraction));
   const next=closest(head,fade*fraction);
   if(!hasReliableHarmony(old)||!hasReliableHarmony(next))continue;
   const focus=focusedCompatibility(old,next);
   const top=ch=>ch.map((value,pitch)=>({value,pitch}))
    .sort((x,y)=>y.value-x.value).slice(0,3);
   const shared=top(old).filter(x=>top(next).some(y=>y.pitch===x.pitch)).length;
   checks.push({focus,passing:focus>=.60&&shared>=2});
  }
  if(checks.length!==3)continue;
  const average=checks.reduce((sum,x)=>sum+x.focus,0)/3;
  const weakest=Math.min(...checks.map(x=>x.focus));
  const matches=average>=.78&&weakest>=.48&&
   checks.filter(x=>x.passing).length>=2;
  const score=average*.75+weakest*.25;
  const candidate={fade,score,weakest,matches};
  if(!best||Number(matches)>Number(best.matches)||
     (matches===best.matches&&score>best.score))best=candidate;
 }
 // If all three aligned checkpoints are untrustworthy, do NOT
 // silently fall back to a misleading whole-song chord average.
 return best||{fade:null,score:0,weakest:0,matches:false};
}
function similarNotes(a,b){
 const tail=a?.outroFinalNotes||a?.outroNotes||a?.outroChroma||a?.chroma;
 const head=b?.introAttackNotes||b?.introNotes||b?.introChroma||b?.chroma;
 if(!hasReliableHarmony(tail)||!hasReliableHarmony(head))
  return {matches:false,score:null,focused:null,reason:"uncertain"};
 const broad=compatibility({chroma:tail},{chroma:head});
 const focused=focusedCompatibility(tail,head);
 const ranked=arr=>arr.map((value,n)=>({value,n})).sort((x,y)=>y.value-x.value);
 const ta=ranked(tail),tb=ranked(head);
 const shared=ta.slice(0,3).some(x=>tb.slice(0,3).some(y=>y.n===x.n));
 const fifth=ta.slice(0,2).some(x=>tb.slice(0,2).some(y=>
  [5,7].includes((x.n-y.n+12)%12)));
 const phraseA=a?.outroPhraseNotes||a?.outroNotes||a?.outroChroma||tail;
 const phraseB=b?.introPhraseNotes||b?.introNotes||b?.introChroma||head;
 const phrase=hasReliableHarmony(phraseA)&&hasReliableHarmony(phraseB)?
  focusedCompatibility(phraseA,phraseB):focused;
 const alignment=bestHarmonicAlignment(a,b);
 const staticMatch=broad>=.74&&focused>=.69&&
  (shared||(fifth&&focused>=.82))&&phrase>=.42;
 // Measured chord progressions veto misleading global-key matches.
 // A few intros contain too few reliable harmonic frames for a full
 // three-point comparison. In that case only an exceptionally strong
 // boundary match PLUS a matching beat pattern may act as a fallback.
 const reliableProgression=alignment&&alignment.score>0;
 const groove=grooveAgreement(a,b);
 const fallback=staticMatch&&broad>=.87&&focused>=.88&&
  phrase>=.84&&groove?.score>=.86;
 const matches=reliableProgression?
  alignment.matches&&(staticMatch||alignment.score>=.89):
  alignment?fallback:staticMatch;
 const score=reliableProgression?alignment.score*.82+focused*.18:
  focused*.54+phrase*.30+broad*.16;
 return {matches,score,focused,phrase,alignment,
  reason:matches?"similar":alignment?"phrase-mismatch":"different"};
}
// A low-energy frame is not necessarily the end of the song. The DJ
// can move its handoff ahead of EOF only when actual DIGITAL silence was
// measured after the last audible frame, never from 'last' alone.
function certifiedMixBoundary(a,dur,end){
 if(!a||!Number.isFinite(dur)||!Number.isFinite(end))return false;
 if(dur-end<=.72)return true;
 return a.confidentTail===true&&Number.isFinite(a.last)&&
  dur-a.last>=1.65&&dur-a.last<=12&&Math.abs(end-a.last)<=.25;
}

// Permit a rhythmic overlap while the outgoing instrumental beat is
// still audible. Previously protected loud endings were always rejected,
// even with matched chords, groove and tempo. Never infer vocal safety
// merely from an absent detection.
function strongInstrumentalBeatBridge(a,b,dur){
 if(!a||!b||a.durationMismatch||b.durationMismatch||
    !Number.isFinite(a.duration)||Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.bpm)||!Number.isFinite(b.bpm)||
    a.bpm<55||a.bpm>210||b.bpm<55||b.bpm>210||
    a.beatConfidence<.30||b.beatConfidence<.30||
    !beatBearingIntro(b,.43)||
    !(a.outroFinalNotes||a.outroNotes||a.outroChroma)||
    !(b.introAttackNotes||b.introNotes||b.introChroma))return null;
 if(a.protectedEnding!==true&&a.dropRelease)return null;
 const end=clamp((Number.isFinite(a.last)?a.last:dur)+.06,25,dur-.035);
 if(dur-end>13||!certifiedMixBoundary(a,dur,end))return null;
 const notes=similarNotes(a,b),groove=grooveAgreement(a,b);
 const ratio=[.5,1,2].map(scale=>a.bpm/(b.bpm*scale))
  .reduce((best,r)=>Math.abs(Math.log2(r))<Math.abs(Math.log2(best))?r:best);
 if(!notes.matches||Number(notes.focused)<.78||
    Number(notes.phrase)<.69||!groove||
    !Number.isFinite(groove.score)||groove.score<.81||
    ratio<.965||ratio>1.035||
    (notes.alignment&&notes.alignment.score>0&&!notes.alignment.matches))
  return null;
 const approxBar=4*60/a.bpm;
 const fade=clamp(notes.alignment?.matches&&Number.isFinite(notes.alignment.fade)?
  notes.alignment.fade:approxBar*1.5,3.5,5.1);
 const begin=end-fade;
 if(begin<14)return null;
 // A karaoke timestamp marks the START of a line. Otherwise require
 // the vocal classifier to have genuinely scanned through the end.
 const lyricEndKnown=Number.isFinite(a.lastLyricAt)&&
  a.lastLyricAt<=begin-5.5;
 const scannedVoiceEnd=Boolean(a.voiceModel&&
  Number.isFinite(a.voiceScannedEnd)&&a.voiceScannedEnd>=end-1&&
  (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<=begin-2.5));
 if(!lyricEndKnown&&!scannedVoiceEnd)return null;
 if((Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>begin-5.5)||
    (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>begin-2.5)||
    (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<2.6)||
    (Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<2.6))return null;
 const entry=Number.isFinite(b.safeIntroAt)?clamp(b.safeIntroAt,0,18):0;
 return {entry,begin,end,fade,kind:"beat",
  tempo:clamp(ratio,.97,1.03),
  gain:a.level&&b.level?clamp(a.level/b.level,.87,1.13):1,
  score:Math.round(notes.score*100),grooveScore:groove.score,
  silenceTrim:!!(a.confidentTail&&a.last<dur-1.65),
  softTailTrim:false,quietCertified:scannedVoiceEnd||lyricEndKnown,
  safeOutroAt:begin,trailing:Math.max(0,dur-end),
  strongBeatBridge:true,instrumentalBeatBridge:true,
  verifiedHarmonicBridge:true,preserveTail:true,
  beatPeriod:60/a.bpm,
  beatAnchor:Number.isFinite(a.beatAnchor)?a.beatAnchor:end,
  nextBeat:Number.isFinite(b.introBeat)?b.introBeat-entry:null};
}

// Regular beat-grid evidence independent of drum timbre: a different kick
// sample must not be treated as a different tempo. Use only for short joins.
function onsetPeriodicity(values,bpm){
 if(!Array.isArray(values)||values.length!==96||
    !Number.isFinite(bpm)||bpm<55||bpm>210)return null;
 // Reject constant sound and discard signed spectral floor before
 // checking multiple genuine pulses in the outgoing/incoming PCM.
 const sorted=values.slice().sort((x,y)=>x-y);
 const floor=sorted[19],top=sorted[93],range=top-floor;
 if(!Number.isFinite(range)||range<.44)return null;
 const gate=floor+range*.32;
 const transients=values.map(v=>Math.max(0,(v-gate)/range));
 if(transients.filter(v=>v>=.48).length<4)return null;
 const corr=lag=>{
  if(!Number.isInteger(lag)||lag<3||lag>48)return -1;
  let xy=0,xx=0,yy=0;
  for(let i=0;i+lag<96;i++){
   const a=transients[i],b=transients[i+lag];
   if(!Number.isFinite(a)||!Number.isFinite(b))return -1;
   xy+=a*b;xx+=a*a;yy+=b*b;
  }
  return xx>.6&&yy>.6?xy/Math.sqrt(xx*yy):-1;
 };
 const lag=24*60/bpm;
 return Math.max(...[lag,2*lag].map(n=>
  Math.max(corr(Math.floor(n)),corr(Math.ceil(n)))));
}
function onsetGridPhase(values,bpm){
 const period=24*60/bpm;
 if(!Array.isArray(values)||values.length!==96||
    !Number.isFinite(period)||period<6||period>27)return 0;
 let best=-Infinity,bestPhase=0;
 for(let phase=0;phase<period;phase+=.5){
  let sum=0,count=0;
  for(let p=phase;p<96;p+=period){
   const i=Math.round(p);
   sum+=Math.max(values[Math.max(0,i-1)]||0,
    values[i]||0,values[Math.min(95,i+1)]||0);
   count++;
  }
  if(sum/Math.max(1,count)>best){
   best=sum/Math.max(1,count);bestPhase=phase;
  }
 }
 return bestPhase/24;
}

// Different kick samples may still share the SAME independently measured
// beat grid. Require repeated strong attacks on BOTH halves, against
// offbeat energy; not merely two songs with similar global BPM.
function independentPulseTrain(values,bpm){
 if(!Array.isArray(values)||values.length!==96||
    !values.every(Number.isFinite)||!Number.isFinite(bpm)||
    bpm<55||bpm>210)return null;
 const sorted=values.slice().sort((a,b)=>a-b);
 const floor=sorted[19],span=sorted[93]-floor;
 if(!Number.isFinite(span)||span<.52)return null;
 const amplitude=values.map(v=>Math.max(0,(v-floor-span*.24)/span));
 const period=24*60/bpm,phase=onsetGridPhase(values,bpm)*24;
 let beats=0,confirmed=0,first=0,second=0;
 for(let p=phase;p<95;p+=period){
  const i=Math.round(p),off=Math.round(p+period*.5);
  if(i<1||i>94||off>95)continue;
  const attack=Math.max(amplitude[i-1],amplitude[i],amplitude[i+1]);
  const between=Math.max(0,amplitude[off]||0);
  beats++;
  if(attack>=.50&&attack>=between+.18){
   confirmed++;
   if(i<48)first++;else second++;
  }
 }
 if(beats<4||confirmed<4||confirmed/beats<.67||
    first<1||second<1)return null;
 return {score:confirmed/beats,beats,confirmed,phase:phase/24};
}
/* A beat match is the SAME pulse structure at the musical boundary, not
   two MP3 files at the same tempo or a high volume-envelope score.
   Compare periodic transients, rhythmic accents and actual boundary chords.
   Distinct drum timbres can pass; unrelated kicks and harmonies cannot. */
function rhythmicGridEvidence(a,b){
 if(!a||!b||!Array.isArray(a.outroOnset)||
    !Array.isArray(b.introOnset)||a.outroOnset.length!==96||
    b.introOnset.length!==96||a.durationMismatch||b.durationMismatch||
    !Number.isFinite(a.bpm)||!Number.isFinite(b.bpm)||
    a.bpm<55||a.bpm>210||b.bpm<55||b.bpm>210||
    a.beatConfidence<.18||b.beatConfidence<.18||
    b.introDrive<.43)return null;
 const tempo=a.bpm/b.bpm;
 if(tempo<.975||tempo>1.025)return null;
 const tailPulse=onsetPeriodicity(a.outroOnset,a.bpm);
 const introPulse=onsetPeriodicity(b.introOnset,b.bpm);
 if(!Number.isFinite(tailPulse)||!Number.isFinite(introPulse)||
    tailPulse<.20||introPulse<.20)return null;
 const g=grooveAgreement(a,b),n=similarNotes(a,b);
 if(!g||!n||!Number.isFinite(n.focused)||
    !Number.isFinite(n.phrase)||n.focused<.76||n.phrase<.65)return null;
 const originalGroove=Boolean(g.score>=.77&&g.correlation>=.545);
 const pulseA=independentPulseTrain(a.outroOnset,a.bpm);
 const pulseB=independentPulseTrain(b.introOnset,b.bpm);
 const key=camelotMatch(a,b);
 // Distinct drum samples may overlap for ONE beat only if both tracks
 // independently have a precise pulse, with strongly agreeing chords.
 const independentGrid=Boolean(!originalGroove&&pulseA&&pulseB&&
   // Real librosa onset confidence often sits around .20-.30. Both
   // independent contrast-certified pulse trains must ALSO be strong.
   tailPulse>=.20&&introPulse>=.20&&
   pulseA.score>=.74&&pulseB.score>=.74&&
   g.score>=.60&&g.correlation>=.18&&
   n.focused>=.83&&n.phrase>=.74&&
   // A short one-beat join does not need matching three full bars:
   // require robust measured boundary chords instead. Bad intermediate
   // chords cannot certify a longer overlap.
   (n.alignment?.matches===true||
    Number(n.alignment?.score)>=.66&&
    Number(n.alignment?.weakest)>=.50||
    !Number(n.alignment?.score)&&n.focused>=.90&&n.phrase>=.86)&&
   (key.weight<.14||key.score>=.60));
 if(!originalGroove&&!independentGrid)return null;
 // A one-beat join can preserve a strong boundary chord even if the
 // songs do not share the same full multi-bar chord progression.
 const chordScore=Number(n.alignment?.score)||0;
 const weakest=Number(n.alignment?.weakest)||0;
 const shortHarmony=n.matches===true||independentGrid||
  chordScore>=.72&&weakest>=.58&&n.focused>=.78&&n.phrase>=.72||
  !chordScore&&n.focused>=.84&&n.phrase>=.80;
 if(!shortHarmony)return null;
 if(key.weight>=.14&&key.score<.54)return null;
 // Independent pulse evidence NEVER unlocks a multi-second crossfade.
 const longCompatible=Boolean(originalGroove&&(
  n.matches===true&&(n.alignment?.matches===true||
    !n.alignment&&n.focused>=.91)||
  chordScore>=.78&&weakest>=.70&&n.focused>=.86&&n.phrase>=.82));
 const score=independentGrid?
   clamp(g.score*.28+n.focused*.27+n.phrase*.15+
     Math.min(pulseA.score,pulseB.score)*.30,0,1):
   clamp(g.score*.37+n.focused*.27+n.phrase*.15+
     Math.min(1,tailPulse)*.105+Math.min(1,introPulse)*.105,0,1);
 return {tempo,groove:g.score,focus:n.focused,phrase:n.phrase,
  independentGrid,longCompatible,pulse:Math.min(tailPulse,introPulse),score};
}
// Mix a rhythm only when we can align the measured final bars to a
// measured rhythmic intro. Without vocal proof use a brief subdued join;
// a multi-second, audible beat blend needs a verified instrumental outro.
// Beat-matched release: preserve the final note but start the incoming
// rhythm on a measured OUTGOING beat, not after the song has gone silent.
// This is deliberately stricter than the silent-tail fallback: it requires
// real onset patterns, a compatible harmonic progression and vocal proof.
// Earlier four-second bars are measured from original PCM, not
// guessed from global BPM or the encoded silent tail.
function alignedEarlyOnsetAgreement(outro,intro,offsetSeconds){
 if(!Array.isArray(outro)||!Array.isArray(intro)||
    outro.length!==96||intro.length!==96||
    !Number.isFinite(offsetSeconds)||
    outro.some(v=>!Number.isFinite(v))||
    intro.some(v=>!Number.isFinite(v)))return null;
 const shift=Math.round(offsetSeconds*24);
 if(shift< -5||shift>32)return null;
 const correlation=(nudge)=>{
  let dot=0,xx=0,yy=0,firstDot=0,firstXX=0,firstYY=0,
      secondDot=0,secondXX=0,secondYY=0,firstCount=0,secondCount=0;
  for(let i=0;i<96;i++){
   const k=i+shift+nudge;
   if(k<0||k>=96)continue;
   const x=Math.max(0,outro[k]),y=Math.max(0,intro[i]);
   dot+=x*y;xx+=x*x;yy+=y*y;
   if(i<48){firstDot+=x*y;firstXX+=x*x;firstYY+=y*y;firstCount++}
   else{secondDot+=x*y;secondXX+=x*x;secondYY+=y*y;secondCount++}
  }
  if(firstCount<30||secondCount<22||xx<1.5||yy<1.5||
     firstXX<.65||firstYY<.65||secondXX<.50||secondYY<.50)
    return null;
  return {score:dot/Math.sqrt(xx*yy),
   first:firstDot/Math.sqrt(firstXX*firstYY),
   second:secondDot/Math.sqrt(secondXX*secondYY)};
 };
 const candidates=[correlation(0),correlation(-1),correlation(1)]
   .filter(Boolean).sort((x,y)=>y.score-x.score);
 const best=candidates[0];
 return best&&best.score>=.62&&best.first>=.40&&best.second>=.40?
  best:null;
}
// Check real four-beat accent contours at the chosen playback offset.
// Global BPM or one isolated kick cannot certify a musical measure.
// If the data is flat/too short we leave this unproven (not a fake match).
// Different drum kits can have the same verified downbeat grid without
// matching waveform magnitudes. This is an independent pulse-only audit,
// NOT permission to cut a vocal or ignore harmonic compatibility.
// Only the outgoing measured four-second window can be used for this check.
function alignedIndependentPulseAgreement(outro,intro,bpm,offsetSeconds){
 if(!Array.isArray(outro)||!Array.isArray(intro)||
    outro.length!==96||intro.length!==96||
    !outro.every(Number.isFinite)||!intro.every(Number.isFinite)||
    !Number.isFinite(bpm)||bpm<55||bpm>210||
    !Number.isFinite(offsetSeconds)||offsetSeconds<-.15||
    offsetSeconds>1.10)return null;
 const a=independentPulseTrain(outro,bpm),
       b=independentPulseTrain(intro,bpm);
 if(!a||!b||a.score<.83||b.score<.83)return null;
 const period=24*60/bpm,offset=offsetSeconds*24;
 const normalize=values=>{
  const sorted=values.slice().sort((x,y)=>x-y);
  const floor=sorted[19],span=sorted[93]-floor;
  if(!(span>=.52))return null;
  return values.map(v=>Math.max(0,(v-floor-span*.24)/span));
 };
 const x=normalize(outro),y=normalize(intro);
 if(!x||!y)return null;
 const pulse=(values,pos)=>{
  const i=Math.round(pos);
  return i>=1&&i<95?Math.max(values[i-1],values[i],values[i+1]):0;
 };
 let hits=0,first=0,second=0,total=0,offbeat=0;
 for(let p=b.phase*24;p<96;p+=period){
  if(p<2||p+offset<2||p+offset>=94||
     p+period/2>=95||p+offset+period/2>=95)continue;
  const out=pulse(x,p+offset),inc=pulse(y,p);
  const outOff=pulse(x,p+offset+period/2),
        incOff=pulse(y,p+period/2);
  total++;
  if(out>=.49&&inc>=.49&&out>=outOff+.17&&inc>=incOff+.17){
   hits++;
   if(p<48)first++;else second++;
  }else if(outOff>out+.15||incOff>inc+.15)offbeat++;
 }
 if(total<5||hits<5||hits/total<.78||
    first<2||second<2||offbeat>0)return null;
 const phaseDelta=Math.abs(((a.phase-b.phase-offsetSeconds+
   (60/bpm)*100)%(60/bpm)));
 const aligned=Math.min(phaseDelta,60/bpm-phaseDelta);
 if(aligned>.075)return null;
 return {score:Math.min(a.score,b.score,hits/total),
   first:first/Math.max(1,total/2),
   second:second/Math.max(1,total/2),
   beats:hits,method:"independent-onset-grid"};
}
function djMeasuredBarAccents(outro,intro,bpm,offsetSeconds){
 if(!Array.isArray(outro)||!Array.isArray(intro)||
    outro.length!==96||intro.length!==96||
    !Number.isFinite(bpm)||bpm<55||bpm>210||
    !Number.isFinite(offsetSeconds))return null;
 const period=24*60/bpm,phase=onsetGridPhase(intro,bpm)*24;
 const outgoing=[],incoming=[];
 const attack=(values,i)=>Math.max(0,values[Math.max(0,i-1)]||0,
   values[i]||0,values[Math.min(95,i+1)]||0);
 for(let n=0;n<12;n++){
  const introAt=Math.round(phase+n*period);
  const outroAt=Math.round(phase+n*period+offsetSeconds*24);
  if(introAt>94||outroAt>94)break;
  if(introAt<1||outroAt<1)continue;
  incoming.push(attack(intro,introAt));
  outgoing.push(attack(outro,outroAt));
 }
 if(incoming.length<5)return null;
 const profile=values=>{
  const mean=values.reduce((a,b)=>a+b,0)/values.length;
  const diffs=values.map(x=>x-mean);
  const variance=diffs.reduce((a,b)=>a+b*b,0);
  return {mean,diffs,variance,contrast:Math.sqrt(variance/values.length)/
   Math.max(.05,mean)};
 };
 const a=profile(outgoing),b=profile(incoming);
 if(a.mean<.12||b.mean<.12)return null;
 // Uniform four-on-the-floor pulses carry no reliable bar accent.
 if(a.contrast<.23&&b.contrast<.23)
  return {reliable:false,score:null,beats:incoming.length};
 if(a.contrast<.23||b.contrast<.23)
  return {reliable:true,score:0,beats:incoming.length};
 const correlation=a.diffs.reduce((sum,x,i)=>sum+x*b.diffs[i],0)/
  Math.sqrt(a.variance*b.variance);
 const score=clamp((correlation+1)/2,0,1);
 return {reliable:true,score,beats:incoming.length};
}
// Fine-grained original-PCM features cover BOTH songs throughout the fade.
// A similar four-second fingerprint or global BPM is not this certificate.
function pcmTransitionSection(track,name){
 const data=track?.pcmTransition,part=data?.[name];
 if(!((data?.version===1&&data.method==="original-pcm-onset-chroma-20ms")||
      (data?.version===2&&data.method==="original-pcm-hpss-onset-chroma-20ms-v2")||
      (data?.version===3&&data.method==="original-pcm-hpss-onset-chroma-20ms-v3-multigrid"))||
    data.sha!==track.sha||!part||
    !Number.isFinite(part.start)||!Number.isFinite(part.end)||
    part.end<=part.start||part.step!==.02||
    !Array.isArray(part.onset)||part.onset.length<150||part.onset.length>5000||
    !part.onset.every(v=>Number.isFinite(v)&&v>=0&&v<=4)||
    !Array.isArray(part.beats)||part.beats.length<8||part.beats.length>250||
    !part.beats.every((t,i)=>Number.isFinite(t)&&t>=part.start&&t<=part.end&&
      (!i||t>part.beats[i-1]))||
    !Array.isArray(part.harmony)||part.harmony.length<6)return null;
 return part;
}
function pcmContourAt(part,time){
 const pos=(time-part.start)/part.step,i=Math.floor(pos),fraction=pos-i;
 if(i<0||i+1>=part.onset.length)return null;
 return part.onset[i]*(1-fraction)+part.onset[i+1]*fraction;
}
function pcmFullBeatFit(outro,intro,begin,entry,rate,fade,diagnosis){
 const reject=reason=>{if(diagnosis)diagnosis.reason=reason;return null;};
 const old=outro.beats.filter(t=>t>=begin-.075&&t<=begin+fade-.12),
  next=intro.beats.map(t=>begin+(t-entry)/rate)
   .filter(t=>t>=begin&&t<=begin+fade-.12);
 if(old.length<8||next.length<8)return reject('observedPulseCount');
 let cursor=0,errors=[],matches=[],first=0,second=0;
 for(const t of next){
  while(cursor+1<old.length&&Math.abs(old[cursor+1]-t)<Math.abs(old[cursor]-t))cursor++;
  const error=old[cursor]-t;
  if(cursor<old.length&&Math.abs(error)<=.075){
   errors.push(error);matches.push({old:old[cursor],next:t});
   if(t<begin+fade/2)first++;else second++;
   cursor++;
  }
 }
 const ratio=errors.length/Math.max(old.length,next.length);
 if(errors.length<8||ratio<.90||first<3||second<3)return reject('observedPulseAgreement');
 const rms=Math.sqrt(errors.reduce((sum,x)=>sum+x*x,0)/errors.length);
 if(rms>.040)return reject('observedPulseTiming');
 // Measure all real transients at their ACTUAL simultaneous positions,
 // including the second half; do not select the best lag after planning.
 const xs=[],ys=[];
 for(let t=.08;t<fade-.12;t+=.02){
  const x=pcmContourAt(outro,begin+t),y=pcmContourAt(intro,entry+t*rate);
  if(x===null||y===null)return reject('pcmBounds');
  xs.push(x);ys.push(y);
 }
 const correlation=(lo,hi)=>{
  const x=xs.slice(lo,hi),y=ys.slice(lo,hi),n=x.length;
  if(n<35)return -1;
  const mx=x.reduce((a,b)=>a+b,0)/n,my=y.reduce((a,b)=>a+b,0)/n;
  let xy=0,xx=0,yy=0;
  for(let i=0;i<n;i++){const a=x[i]-mx,b=y[i]-my;xy+=a*b;xx+=a*a;yy+=b*b}
  return xx>1e-6&&yy>1e-6?xy/Math.sqrt(xx*yy):-1;
 };
 const half=Math.floor(xs.length/2),onset=correlation(0,xs.length),
  firstHalf=correlation(0,half),secondHalf=correlation(half,xs.length);
 const peak=(part,t)=>Math.max(...[-.03,-.01,.01,.03].map(d=>pcmContourAt(part,t+d)??0));
 const strongHits=matches.filter(m=>peak(outro,m.old)>=.35&&
  peak(intro,entry+(m.next-begin)*rate)>=.35).length;
 const attackSupport=strongHits/matches.length;
 // Different drum patterns can share actual beats without sharing an
 // amplitude contour. Only a substantially stronger 12-pulse certificate
 // may use that path: >=95% one-to-one matches, <=25ms RMS, five in each
 // half, and independently strong PCM attacks on both recordings.
 const observedPulses=errors.length>=12&&ratio>=.95&&rms<=.025&&
  first>=5&&second>=5&&attackSupport>=.90;
 const correlated=onset>=.36&&firstHalf>=.22&&secondHalf>=.22;
 if(!correlated&&!observedPulses)return reject('contourOrPulseSupport');
 return {beats:errors.length,ratio,rms,onset,firstHalf,secondHalf,
  observedPulses:!correlated&&observedPulses,firstBeats:first,secondBeats:second,
  attackSupport,score:correlated?onset:ratio*(1-rms/.10)};
}
// Compatible musical keys need not play identical chords. Check the
// actual HPSS harmonic phrase and bound semitone/tritone clashes at every
// half-second of the overlap, rather than treating drum timbre as harmony.
function pcmCompatibleKeyHarmony(outro,intro,begin,entry,rate,fade){
 const close=(part,t)=>{
  let row=null,d=Infinity;
  for(const r of part.harmony){const delta=Math.abs(r.t-t);if(delta<d){d=delta;row=r}}
  return d<=.30&&Number.isFinite(row?.tonalRatio)&&Number.isFinite(row?.rms)&&
   row.rms>=.005&&Array.isArray(row.notes)&&row.notes.length===12&&
   row.notes.every(x=>Number.isFinite(x)&&x>=0)?row.notes:null;
 };
 const a=[],b=[],scores=[],clashes=[],excessClashes=[];
 for(let t=.5;t<=fade-.5;t+=.5){
  const x=close(outro,begin+t),y=close(intro,entry+t*rate);
  if(!x||!y)return null;
  const normalize=z=>{
   const v=focusedChroma(z),sum=v.reduce((p,q)=>p+q,0);
   return sum>.025?v.map(n=>n/sum):null;
  };
  const xx=normalize(x),yy=normalize(y);
  if(!xx||!yy)return null;
  let clash=0;
  for(let p=0;p<12;p++)clash+=xx[p]*(yy[(p+1)%12]+yy[(p+11)%12]+.5*yy[(p+6)%12]);
  const intrinsic=z=>z.reduce((sum,n,p)=>sum+n*(z[(p+1)%12]+z[(p+11)%12]+.5*z[(p+6)%12]),0);
  clashes.push(clash);excessClashes.push(clash-Math.max(intrinsic(xx),intrinsic(yy)));
  scores.push(focusedCompatibility(x,y));a.push(x);b.push(y);
 }
 // Compare added roughness to the source arrangements themselves. Dense
 // seventh chords are not unsafe merely for exceeding a fixed flat-spectrum
 // threshold; the blend may not add >5 percentage points at any frame.
 if(a.length<6||Math.max(...clashes)>.45||Math.max(...excessClashes)>.05)return null;
 const mean=rows=>Array.from({length:12},(_,p)=>rows.reduce((sum,r)=>sum+r[p],0)/rows.length);
 const ka=camelotEstimate(mean(a)),kb=camelotEstimate(mean(b));
 if(!ka||!kb||Math.min(ka.confidence,kb.confidence)<.70)return null;
 const relation=camelotMatch({camelot:ka},{camelot:kb});
 if(relation.score<.92)return null;
 return {compatibleKey:true,average:scores.reduce((a,b)=>a+b,0)/scores.length,
  weakest:Math.min(...scores),keyFrom:ka.code,keyTo:kb.code,
  keyConfidence:Math.min(ka.confidence,kb.confidence),
  keyCompatibility:relation.score,dissonanceMax:Math.max(...excessClashes),rawDissonanceMax:Math.max(...clashes)};
}
function pcmFullHarmony(outro,intro,begin,entry,rate,fade){
 const frames=intro.harmony.filter(row=>Number.isFinite(row?.t)&&
  row.t>=entry+.25&&row.t<=entry+fade*rate-.25);
 // An original percussive intro need not contain the SAME chord as the
 // outgoing arrangement. Require measured HPSS tonal power <=12% in
 // EVERY half-second frame and no dominant pitched note, not flat or
 // missing chroma masquerading as a harmonic match.
 const percussiveIntro=frames.length>=Math.floor(fade*rate*2)-2&&
  frames.length>=6&&frames.every(row=>
   Number.isFinite(row.tonalRatio)&&row.tonalRatio>=0&&row.tonalRatio<=.12&&
   Number.isFinite(row.rms)&&row.rms>=.005&&
   Array.isArray(row.notes)&&row.notes.length===12&&
   row.notes.every(Number.isFinite)&&Math.max(...row.notes)<=.23);
 if(percussiveIntro)return {percussiveIntro:true,average:null,weakest:null,
  tonalRatioMax:Math.max(...frames.map(row=>row.tonalRatio)),
  tonalPeakMax:Math.max(...frames.map(row=>Math.max(...row.notes))),
  measuredRmsMin:Math.min(...frames.map(row=>row.rms)),frames:frames.length};
 const keyCompatible=pcmCompatibleKeyHarmony(outro,intro,begin,entry,rate,fade);
 const closest=(part,time)=>{
  let winner=null,distance=Infinity;
  for(const row of part.harmony){
   const delta=Math.abs(row?.t-time);
   if(delta<distance){distance=delta;winner=row?.notes}
  }
  return distance<=.30&&hasReliableHarmony(winner)?winner:null;
 };
 const scores=[];let shared=0;
 for(const f of [.16,.38,.62,.84]){
  const a=closest(outro,begin+fade*f),b=closest(intro,entry+fade*f*rate);
  if(!a||!b)return keyCompatible;
  const top=x=>x.map((v,p)=>({v,p})).sort((a,b)=>b.v-a.v).slice(0,3);
  if(top(a).filter(x=>top(b).some(y=>y.p===x.p)).length>=2)shared++;
  scores.push(focusedCompatibility(a,b));
 }
 const average=scores.reduce((a,b)=>a+b,0)/scores.length,
  weakest=Math.min(...scores);
 return average>=.78&&weakest>=.60&&shared>=3?{average,weakest}:keyCompatible;
}
// Preserving a file tail can include measured digital silence. Silence is
// not missing chroma and cannot create a harmonic clash. Keep the existing
// key and clash limits on every meaningful frame; bound even an unknown
// quiet frame by its worst possible cross interaction at the actual gain.
function pcmPreservedTailHarmony(outro,intro,begin,rate,fade,entrance='native-tail-sine-033-v1',vocalAt=null){
 if(!['native-tail-sine-033-v1','first-attack-033-v1','vocal-handoff-foreground-v1','rhythmic-tail-foreground-v1'].includes(entrance)||['vocal-handoff-foreground-v1','rhythmic-tail-foreground-v1'].includes(entrance)&&(!Number.isFinite(vocalAt)||vocalAt<.6||vocalAt>fade-(entrance==='rhythmic-tail-foreground-v1'?.3:.6)))return null;
 const nearest=(part,t)=>{
  let row=null,distance=Infinity;
  for(const r of part.harmony){const d=Math.abs(r.t-t);if(d<distance){distance=d;row=r}}
  return distance<=.30&&Number.isFinite(row?.rms)&&row.rms>=0&&Number.isFinite(row?.tonalRatio)?row:null;
 };
 const normalize=notes=>{
  if(!Array.isArray(notes)||notes.length!==12||!notes.every(n=>Number.isFinite(n)&&n>=0))return null;
  const x=focusedChroma(notes),sum=x.reduce((s,n)=>s+n,0);return sum>.025?x.map(n=>n/sum):null;
 };
 const rough=x=>x.reduce((s,n,p)=>s+n*(x[(p+1)%12]+x[(p+11)%12]+.5*x[(p+6)%12]),0);
 const source=[],target=[],clashes=[],excess=[];let boundedQuiet=0,frames=0;
 for(let t=.5;t<=fade-.5;t+=.5){
  const a=nearest(outro,begin+t),b=nearest(intro,t*rate);if(!a||!b)return null;frames++;
  const rise=Number.isFinite(vocalAt)?clamp((t-(vocalAt-.3))/.6,0,1):0;
  const incomingGain=['vocal-handoff-foreground-v1','rhythmic-tail-foreground-v1'].includes(entrance)?.33+.67*rise*rise*(3-2*rise):entrance==='first-attack-033-v1'?.33:.33*Math.sin(Math.min(1,t/fade*1.5)*Math.PI/2),
   aa=a.rms,bb=b.rms*incomingGain,w=aa+bb>0?4*aa*bb/(aa+bb)**2:0;
  if((a.rms<.005||b.rms<.005)&&w<=.05){boundedQuiet++;continue;}
  const x=normalize(a.notes),y=normalize(b.notes);if(!x||!y)return null;
  let clash=0;for(let p=0;p<12;p++)clash+=x[p]*(y[(p+1)%12]+y[(p+11)%12]+.5*y[(p+6)%12]);
  clashes.push(clash);excess.push(clash-Math.max(rough(x),rough(y)));
  if(a.rms>=.005&&b.rms>=.005){source.push(a.notes);target.push(b.notes);}
 }
 if(source.length<6||Math.max(...clashes)>.45||Math.max(...excess)>.05)return null;
 const mean=rows=>Array.from({length:12},(_,p)=>rows.reduce((s,r)=>s+r[p],0)/rows.length),
  a=camelotEstimate(mean(source)),b=camelotEstimate(mean(target));
 if(!a||!b||Math.min(a.confidence,b.confidence)<.70||camelotMatch({camelot:a},{camelot:b}).score<.92)return null;
 return {method:'pcm-key-with-quiet-frame-bound-v1',compatibleKey:true,keyFrom:a.code,keyTo:b.code,
  keyConfidence:Math.min(a.confidence,b.confidence),keyCompatibility:camelotMatch({camelot:a},{camelot:b}).score,
  dissonanceMax:Math.max(...excess),rawDissonanceMax:Math.max(...clashes),
  frames,sharedTonalFrames:source.length,boundedQuietFrames:boundedQuiet,quietInteractionMaximum:.05,
  sourceGain:1,incomingEnvelope:entrance};
}
// Offline pair plans contain only the validated cue and evidence summary.
// The large PCM contours stay in audit artifacts, never in the PWA index.
function indexedFullBeatBridge(a,b,dur){
 const record=a?.pcmBeatPlans?.[b?.sha],p=record?.cue;
 const expanded=record?.version===2&&p?.fullBeatSearchVersion===2;
 if(record?.version===2&&!expanded)return null;
 if(expanded&&(!p.renderEvidence||p.outputHeadroom==null))return null;
 const sourceBpm=expanded?p.sourceTempoBpm:a?.bpm,targetBpm=expanded?p.targetTempoBpm:b?.bpm;
 if(![1,2].includes(record?.version)||record.fromSha!==a?.sha||record.toSha!==b?.sha||
    !p||!incomingContentDecision(b,p).allowed||a.durationMismatch||b.durationMismatch||
    !Number.isFinite(dur)||Math.abs(dur-a.duration)>1.5||
    Math.abs(record.sourceDuration-a.duration)>.1||
    Math.abs(record.nextDuration-b.duration)>.1||
    !beatBearingIntro(b,.39)||p.kind!=="beat"||p.measuredFullBeat!==true||
    p.quietCertified!==false||p.nativeTailFullBeat!==true||p.preserveTail!==true||p.silenceTrim!==false||
    ![p.begin,p.end,p.fade,p.entry,p.tempo,p.gain,p.beatAnchor,p.nextBeat,
      p.beatPeriod,p.measuredBeatCount,p.beatPulseAgreement,
      p.measuredPlacementError,p.grooveScore,p.fullOnsetFirst,
      p.fullOnsetSecond].every(Number.isFinite)||
    p.fade<4.5||p.fade>(expanded?16:8)||p.begin<26||
    Math.abs(p.end-p.begin-p.fade)>.001||
    Math.abs(p.end-(dur-.035))>.01||
    (expanded?(!Number.isFinite(p.entry)||p.entry>musicalIntroEntry(b)+8):p.entry!==musicalIntroEntry(b))||
    !Number.isFinite(sourceBpm)||!Number.isFinite(targetBpm)||sourceBpm<55||sourceBpm>210||targetBpm<55||targetBpm>210||
    p.tempo<.95||p.tempo>1.05||
    !Number.isFinite(p.nominalTempo)||Math.abs(p.nominalTempo-sourceBpm/targetBpm)>.0001||
    Math.abs(p.tempo/p.nominalTempo-1)>.025||p.gain!==1||
    Math.abs(p.beatPeriod-60/sourceBpm)>.0001||
    p.measuredBeatCount<8||p.beatPulseAgreement<.90||
    p.measuredPlacementError<0||p.measuredPlacementError>.040||
    p.grooveScore<.36)return null;
 if(p.measuredPulseMode){
  if(p.measuredBeatCount<12||p.beatPulseAgreement<.95||p.measuredPlacementError>.025||
     ![p.fullPulseFirst,p.fullPulseSecond,p.fullPulseAttackSupport].every(Number.isFinite)||
     p.fullPulseFirst<5||p.fullPulseSecond<5||p.fullPulseAttackSupport<.90)return null;
 }else if(p.fullOnsetFirst<.22||p.fullOnsetSecond<.22)return null;
 if(p.percussiveIntro===true){
  if(![2,3].includes(p.introPcmVersion)||
     ![p.introTonalRatioMax,p.introTonalPeakMax,p.introMeasuredRmsMin,p.introTonalFrames].every(Number.isFinite)||
     p.introTonalRatioMax<0||p.introTonalRatioMax>.12||p.introTonalPeakMax>.23||
     p.introMeasuredRmsMin<.005||p.introTonalFrames<6)return null;
 }else if(p.harmonicMode==="compatible-key"){
  if(![2,3].includes(p.introPcmVersion)||![2,3].includes(p.outroPcmVersion)||
     !Number.isFinite(p.harmonicKeyConfidence)||p.harmonicKeyConfidence<.70||
     !Number.isFinite(p.harmonicDissonanceMax)||p.harmonicDissonanceMax>.05||
     !Number.isFinite(p.harmonicRawDissonanceMax)||p.harmonicRawDissonanceMax>.45||
     !/^(?:[1-9]|1[0-2])[AB]$/.test(p.harmonicKeyFrom||"")||
     !/^(?:[1-9]|1[0-2])[AB]$/.test(p.harmonicKeyTo||"")||
     camelotMatch({camelot:p.harmonicKeyFrom},{camelot:p.harmonicKeyTo}).score<.92)return null;
 }else if(!Number.isFinite(p.harmonicScore)||!Number.isFinite(p.harmonicWeakest)||
   p.harmonicScore<.78||p.harmonicWeakest<.60)return null;
 const firstVoice=Math.min(Number.isFinite(b.firstVoiceAt)?b.firstVoiceAt:Infinity,
   Number.isFinite(b.firstLyricAt)?b.firstLyricAt:Infinity);
 if(!Number.isFinite(firstVoice)||(firstVoice-p.entry)/Math.max(1,p.tempo)<p.fade+.65)return null;
 if(p.outputHeadroom!=null&&(!Number.isFinite(p.outputHeadroom)||p.outputHeadroom<=0||p.outputHeadroom>1||
   p.renderEvidence?.sourceSha!==a.sha||p.renderEvidence?.targetSha!==b.sha||
   p.renderEvidence?.timingVerified!==true||p.renderEvidence?.pitchPreserved!==true||
   !Number.isFinite(p.renderEvidence?.peakBound)||p.renderEvidence.peakBound>.961))return null;
 return {...p,sourceSha:a.sha,targetSha:b.sha};
}
// Internal entry/exit windows are independently certified offline. They
// require a rendered common signal: the generic crossfade cannot choose
// an arbitrary interior entry or fade the last sung phrase by accident.
function indexedStructuralBeatBridge(a,b,dur){
 const record=a?.structuralBeatPlans?.[b?.sha];
 if(!record)return null;
 const position=Number.isFinite(a?.mixPosition)?a.mixPosition:0;
 const eligible=[];
 for(const p of record.cues||[record.cue]){
  if(!p||p.begin-(p.composite?.preRoll||.3)<position-.04)continue;
  const valid=validateStructuralBeatCue(record,p,a,b,dur);
  if(valid)eligible.push({cue:valid,content:p.nativeCleanTail?{penalty:0}:structuralContentDecision(a,p)});
 }
 const attack=p=>p.preservedEntrance==='first-attack-033-v1'&&p.composite?.postRenderRhythm?.rmsSeconds<=.025;
 eligible.sort((x,y)=>x.content.penalty-y.content.penalty||Number(y.cue.measuredFullBeat)-Number(x.cue.measuredFullBeat)||Number(y.cue.nativeOriginalReturn===true)-Number(x.cue.nativeOriginalReturn===true)||Number(attack(y.cue))-Number(attack(x.cue)));
 return eligible[0]?.cue||null;
}
function structuralContentDecision(a,p){
 const m=a?.musicalContent,end=p?.end;
 const reject=(reason,details={})=>({allowed:false,reason,penalty:Infinity,...details});
 if(m?.version!==1||m.sourceSha!==a?.sha||m.wholeCoverageVerified!==true||
    !Number.isFinite(m.sourceDuration)||Math.abs(m.sourceDuration-a.duration)>.1||
    ![m.audibleStart,m.audibleEnd,end].every(Number.isFinite)||
    !Array.isArray(m.vocalRegions)||!Array.isArray(m.boundaryTimes)||!Array.isArray(m.cutEvidence))return reject('missing-whole-content-evidence');
 if(p?.preservedFileTail===true){
  const c=p.composite;
  if(p.nativeTailFullBeat!==true||p.preserveTail!==true||Math.abs(end-a.duration)>.001||
     c?.outgoingEnvelope!=='unity-through-decoded-eof-v1'||c.sourceSha!==a.sha||
     !Number.isFinite(c.sourceReadThrough)||Math.abs(c.sourceReadThrough-a.duration)>.1)return reject('missing-preserved-eof-proof');
  return {allowed:true,reason:'entire-outgoing-file-preserved',penalty:0,remainingSeconds:0,unplayedFraction:0,semanticSectionsVerified:false};
 }
 const remaining=Math.max(0,m.audibleEnd-end),span=m.audibleEnd-m.audibleStart;
 if(span<=0||end<m.audibleStart||end>m.audibleEnd+.1)return reject('invalid-content-span');
 const fraction=remaining/span;
 const futureVoice=m.vocalRegions.reduce((sum,r)=>sum+Math.max(0,Math.min(r[1],m.audibleEnd)-Math.max(r[0],end)),0);
 const futureLyrics=[a.lastLyricAt,...(a.lyricStarts||[])].filter(t=>Number.isFinite(t)&&t>=end-.01&&t<m.audibleEnd+.1);
 const futureSections=m.boundaryTimes.filter(t=>Number.isFinite(t)&&t>end+.5&&t<m.audibleEnd-2);
 const details={remainingSeconds:remaining,unplayedFraction:fraction,futureVocalSeconds:futureVoice,
  positiveFutureLyrics:futureLyrics.length,futureSectionHypotheses:futureSections.length,semanticSectionsVerified:false};
 if(futureLyrics.length)return reject('future-lyric-content',details);
 if(futureVoice>.2||Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>end+.2)return reject('future-vocal-content',details);
 if(futureSections.length)return reject('future-section-change',details);
 const tail=m.cutEvidence.find(c=>Number.isFinite(c.end)&&Math.abs(c.end-end)<.001);
 if(!tail||![tail.remainingEnergyRatio,tail.maximumRemainingBlockRatio].every(Number.isFinite))return reject('missing-remaining-pcm-evidence',details);
 if(tail.remainingEnergyRatio>1.1||tail.maximumRemainingBlockRatio>1.35)return reject('remaining-energy-rise-or-build-unknown',details);
 // Short final instrumental groups are bounded in BOTH time and proportion.
 // This is a conservative fallback, not a semantic chorus/solo classifier.
 const short=remaining<=12&&fraction<=.10;
 const r=tail.repetition;
 const repeated=remaining<=36&&fraction<=.20&&tail.remainingEnergyRatio<=.85&&
  r?.method==='original-pcm-bar-repetition-v1'&&r.sourceSha===a.sha&&Math.abs(r.cut-end)<.001&&
  r.comparedBars>=8&&r.minimumSimilarity>=.96&&r.maximumBassGrowth<=1.1&&r.futureVocalSeconds<=.2;
 if(!short&&!repeated)return reject('too-much-unverified-musical-content',details);
 return {allowed:true,reason:short?'bounded-final-instrumental-group':'pcm-repeated-decaying-instrumental-ending',
  penalty:fraction*100+remaining/10+Math.max(0,tail.remainingEnergyRatio-.5)*2,...details};
}
function incomingContentDecision(b,p){
 const exposure=p?.composite?.introductionExposure;
 // Entry zero alone does not preserve an introduction: it can be played
 // inaudibly underneath the outgoing recording. Failed rendered exposure
 // must veto the cue before its rhythmic certificate can promote it.
 if(exposure&&(exposure.accepted!==true||exposure.targetSha!==b?.sha||
    exposure.assetSha256!==p?.composite?.sha256||
    exposure.method!=='rendered-introduction-band-masking-screen-v2'))
  return {allowed:false,reason:'rendered-incoming-introduction-obscured',skippedSeconds:0};
 if(!Number.isFinite(p?.entry)||p.entry<0)return {allowed:false,reason:'invalid-entry'};
 if(p.entry<=.001)return {allowed:true,reason:'incoming-recording-from-start',skippedSeconds:0};
 const proof=b?.musicalContent?.leadingDigitalSilence;
 if(proof&&proof.sourceSha===b?.sha&&proof.method==='original-stereo-peak-prefix-v1'&&proof.sampleRate>=44100&&
    Number.isFinite(proof.through)&&proof.through>=p.entry&&Number.isFinite(proof.maximumPeak)&&proof.maximumPeak<=.0001)
  return {allowed:true,reason:'verified-digital-silence-only',skippedSeconds:0};
 return {allowed:false,reason:'unverified-incoming-content-skip',skippedSeconds:p.entry};
}
function validExactSilentSuffix(p,source){
 return p?.method==='original-stereo-exact-zero-suffix-v1'&&p.sourceSha===source?.sha&&
  /^[a-f0-9]{64}$/.test(p.sourceSha256)&&p.threshold===0&&
  [p.zeroFrom,p.through].every(Number.isFinite)&&Math.abs(p.through-source.duration)<.001&&
  p.through-p.zeroFrom>=.25&&p.through-p.zeroFrom<=3&&[44100,48000].every(rate=>{
   const r=p.rates?.[rate];return r&&Number.isInteger(r.frames)&&Number.isInteger(r.nonzeroThroughFrame)&&
    r.frames>0&&r.nonzeroThroughFrame>=0&&r.nonzeroThroughFrame<r.frames&&r.maximumSuffixPeak===0&&
    /^[a-f0-9]{64}$/.test(r.pcmSha256)&&Math.abs(r.decodedDuration-r.frames/rate)<1e-9&&
    Math.abs(r.decodedDuration-p.through)<.1&&Math.abs(r.zeroFrom-r.nonzeroThroughFrame/rate)<1e-9&&
    r.zeroFrom<=p.zeroFrom+1e-9&&p.zeroFrom<=r.decodedDuration-.25;
  })&&Math.abs(p.zeroFrom-Math.max(p.rates[44100].zeroFrom,p.rates[48000].zeroFrom))<1e-9;
}
function validatePreservedFileTailCue(record,p,a,b,dur){
 const e=p?.structuralEvidence,c=p?.composite,h=p?.harmonicEvidence,r=c?.postRenderRhythm,g=e?.incomingWholeOverlap;
 const strict=p?.measuredFullBeat===true&&p?.metricalRhythmic===false&&p?.rhythmicTailWindow!==true;
 const rhythmic=p?.measuredFullBeat===false&&p?.metricalRhythmic===true&&p?.rhythmicTailWindow===true;
 const pickup=p?.measuredFullBeat===false&&p?.metricalRhythmic===true&&p?.metricalPickupWindow===true&&p?.rhythmicTailWindow!==true;
 const w=e?.rhythmicWindow,t=r?.tailEvidence;
 const resampled=c?.resampledCommonProof,rr=resampled?.rhythm;
 const pickupRendered=v=>v?.method==='rendered-hpss-attacks-v1'&&v.mode==='metrical-rhythmic'&&v.accepted===true&&
  [v.matches,v.rmsSeconds,v.downbeatRmsSeconds,v.maximumDownbeatError].every(Number.isFinite)&&
  v.matches>=8&&v.rmsSeconds>=0&&v.rmsSeconds<=.020&&v.downbeatsVerified===true&&v.downbeatMatches===e.bars&&
  v.downbeatRmsSeconds>=0&&v.downbeatRmsSeconds<=.025&&v.maximumDownbeatError>=0&&v.maximumDownbeatError<=.05&&
  Array.isArray(v.sharedPerBar)&&v.sharedPerBar.length===e.bars&&v.sharedPerBar.every(n=>Number.isInteger(n)&&n>=2);
 const pickupCertificate=e?.metricalCertificate;
 const clockBound=(v,sha,duration)=>v?.method==='original-mp3-gapless-metadata-v1'&&v.sourceSha===sha&&[44100,48000].includes(v.sampleRate)&&
  [v.rawFrames,v.decodedFrames,v.primingFrames,v.paddingFrames].every(Number.isInteger)&&v.decodedFrames>26*v.sampleRate&&
  v.primingFrames>=0&&v.primingFrames<=v.sampleRate*.1&&v.paddingFrames>=0&&v.paddingFrames<=v.sampleRate*.1&&
  v.rawFrames===v.decodedFrames+v.primingFrames+v.paddingFrames&&Math.abs(v.decodedFrames/v.sampleRate-duration)<.002;

 const originalReturn=p?.nativeOriginalReturn!==true||clockBound(c?.nativeSplice?.sourceClock,a?.sha,a?.duration)&&clockBound(c?.nativeSplice?.targetClock,b?.sha,b?.duration)&&c?.nativeSplice?.method==='original-pcm-native-return-v1'&&c.nativeSplice.targetSha===b?.sha&&
  c.nativeSplice.sampleRate===48000&&c.nativeSplice.verifiedFrames===4800&&c.nativeSplice.unmodifiedOriginalComparison===true&&
  [c.nativeSplice.returnStart,c.nativeSplice.returnEnd,c.nativeSplice.nativeResumeSeconds,c.nativeSplice.maximumLast100msDifference,c.nativeSplice.encodedMaximumDifference].every(Number.isFinite)&&
  c.nativeSplice.returnStart>=c.nativeHandoffAt+.849&&c.nativeSplice.returnEnd<=c.nativeRevealAt-.3&&
  c.nativeSplice.returnStart<=c.nativeHandoffAt+1.081&&Math.abs(c.nativeSplice.returnEnd-c.nativeSplice.returnStart-.02)<.00001&&
  Number.isFinite(c.nativeSplice.returnEnergyRatio)&&c.nativeSplice.returnEnergyRatio>=.85&&c.nativeSplice.returnEnergyRatio<=1.000001&&c.nativeSplice.maximumLast100msDifference>=0&&c.nativeSplice.maximumLast100msDifference<=2e-6&&
  c.nativeSplice.encodedMaximumDifference>=0&&c.nativeSplice.encodedMaximumDifference<=2e-6&&
  [44100,48000].every(rate=>{const v=c.nativeDecoderProof?.rates?.[rate]?.nativeSplice;return v?.method==='actual-native-original-splice-v1'&&v.clockMethod==='original-mp3-gapless-metadata-v1'&&v.targetSha===b.sha&&v.frames===Math.round(rate*.1)&&
   Number.isFinite(v.minimumCorrelation)&&v.minimumCorrelation>=.99&&Number.isFinite(v.maximumRelativeRms)&&v.maximumRelativeRms>=0&&v.maximumRelativeRms<=.1&&Array.isArray(v.browsers)&&v.browsers.length===2&&v.browsers.includes('chromium')&&v.browsers.includes('webkit')});
 const pickupAnchors=pickup&&Array.isArray(e.sourceObservedDownbeats)&&Array.isArray(e.targetObservedDownbeats)&&
  e.sourceObservedDownbeats.length===e.bars&&e.targetObservedDownbeats.length===e.bars&&
  Array.isArray(e.sourceModelDownbeats)&&Array.isArray(e.targetModelDownbeats)&&
  e.sourceModelDownbeats.length===e.bars+1&&e.targetModelDownbeats.length===e.bars+1&&
  [e.sourceObservedDownbeats,e.targetObservedDownbeats,e.sourceModelDownbeats,e.targetModelDownbeats].every(v=>v.every((n,i)=>Number.isFinite(n)&&(!i||n>v[i-1])))&&
  e.sourceObservedDownbeats.every((t,i)=>Math.abs(t-e.sourceModelDownbeats[i])<=.075&&Math.abs(t-p.begin-e.targetObservedDownbeats[i]/p.tempo)<=.05)&&
  e.targetObservedDownbeats.every((t,i)=>Math.abs(t-e.targetModelDownbeats[i])<=.075);
 const pickupValid=pickup&&p.nativeOriginalReturn===true&&originalReturn&&pickupAnchors&&pickupCertificate?.method==='observed-bar-anchors-metrical-hypotheses-v2'&&
  pickupCertificate.originalModelAnchorsRetained===true&&
  [pickupCertificate.gridRms,pickupCertificate.gridMaximum,pickupCertificate.observedSharedRms,pickupCertificate.observedShared,
   pickupCertificate.minimumSharedPerBar,pickupCertificate.observedDownbeats,pickupCertificate.modelGridPoints,
   pickupCertificate.maximumModelAnchorRefinement,pickupCertificate.observedBarPairRms,pickupCertificate.observedBarPairMaximum].every(Number.isFinite)&&
  pickupCertificate.gridRms>=0&&pickupCertificate.gridRms<=.025&&pickupCertificate.gridMaximum>=0&&pickupCertificate.gridMaximum<=.05&&
  pickupCertificate.observedSharedRms>=0&&pickupCertificate.observedSharedRms<=.020&&pickupCertificate.observedShared>=8&&
  pickupCertificate.minimumSharedPerBar>=2&&pickupCertificate.observedDownbeats===e.bars&&pickupCertificate.modelGridPoints===e.bars*e.beatsPerBar&&
  pickupCertificate.maximumModelAnchorRefinement>=0&&pickupCertificate.maximumModelAnchorRefinement<=.075&&
  pickupCertificate.observedBarPairRms>=0&&pickupCertificate.observedBarPairRms<=.025&&pickupCertificate.observedBarPairMaximum>=0&&pickupCertificate.observedBarPairMaximum<=.05&&
  p.preservedEntrance==='metrical-pickup-033-v1'&&c?.renderedEntrance===p.preservedEntrance&&c.releaseSeconds===1.5&&
  c.envelopeVersion===4&&c.sampleRate===48000&&c.nativeDecoderProof?.method==='actual-browser-decode-v1'&&c.nativeDecoderProof.assetSha256===c.sha256&&
  [44100,48000].every(rate=>{const v=c.nativeDecoderProof.rates?.[rate];return v&&[v.samplePeak,v.overlapPeak].every(Number.isFinite)&&v.samplePeak>0&&v.samplePeak<=.9992&&v.overlapPeak>=0&&v.overlapPeak<=.962&&Array.isArray(v.browsers)&&v.browsers.length===2&&v.browsers.includes('chromium')&&v.browsers.includes('webkit')})&&
  pickupRendered(r)&&resampled?.method==='encoded-common-resampling-v1'&&resampled.sampleRate===44100&&resampled.assetSha256===c.sha256&&
  [resampled.samplePeak,resampled.oversampledPeak,resampled.oversampledOverlapPeak].every(Number.isFinite)&&resampled.samplePeak>0&&resampled.samplePeak<=.9992&&resampled.oversampledPeak<=1&&resampled.oversampledOverlapPeak<=.961&&pickupRendered(rr)&&
  c.levelContinuity?.method==='rendered-half-second-eof-rms-v1'&&Number.isFinite(c.levelContinuity.changeDb)&&Math.abs(c.levelContinuity.changeDb)<=3;
 const exact=e?.exactSilentSuffix;
 const exactRendered=(render,rate)=>{
  const tail=render?.exactSilentSuffix;
  return render?.method==='rendered-hpss-attacks-v1'&&render.mode==='full-pcm'&&render.accepted===true&&
   [render.matches,render.agreement,render.rmsSeconds,render.firstHalfMatches,render.secondHalfMatches,render.beatVerificationSeconds,
    render.downbeatRmsSeconds,render.maximumDownbeatError].every(Number.isFinite)&&
   render.matches>=8&&render.agreement>=.9&&render.agreement<=1&&render.rmsSeconds>=0&&render.rmsSeconds<=.04&&
   render.firstHalfMatches>=3&&render.secondHalfMatches>=3&&render.downbeatsVerified===true&&render.downbeatMatches===e.bars&&
   render.downbeatRmsSeconds>=0&&render.downbeatRmsSeconds<=.025&&render.maximumDownbeatError>=0&&render.maximumDownbeatError<=.05&&
   Math.abs(render.beatVerificationSeconds-exact.beatVerificationSeconds)<.001&&
   tail?.method==='unmodified-original-exact-zero-tail-v1'&&tail.accepted===true&&tail.sourceSha===a.sha&&tail.sampleRate===rate&&
   tail.maximumPeak===0&&tail.sourceGainApplied===false&&tail.searchedEntireTail===true&&
   Number.isInteger(tail.verifiedFrames)&&tail.verifiedFrames>=rate*.25&&
   [tail.beatVerificationSeconds,tail.sourceTailThrough,tail.actualZeroFromSeconds].every(Number.isFinite)&&
   Math.abs(tail.beatVerificationSeconds-exact.beatVerificationSeconds)<.001&&Math.abs(tail.sourceTailThrough-p.fade)<.001&&
   Math.abs(tail.actualZeroFromSeconds-exact.beatVerificationSeconds)<=.001;
 };
 const exactValid=strict&&validExactSilentSuffix(exact,a)&&Number.isFinite(exact.beatVerificationSeconds)&&
  exact.beatVerificationSeconds>=4.5&&Math.abs(exact.beatVerificationSeconds-(exact.zeroFrom-p.begin))<.001&&
  c?.sampleRate===48000&&exactRendered(r,48000)&&resampled?.method==='encoded-common-resampling-v1'&&
  resampled.sampleRate===44100&&resampled.assetSha256===c.sha256&&
  [resampled.samplePeak,resampled.oversampledPeak,resampled.oversampledOverlapPeak].every(Number.isFinite)&&
  resampled.samplePeak>0&&resampled.samplePeak<=.9992&&resampled.oversampledPeak<=1&&resampled.oversampledOverlapPeak<=.961&&exactRendered(rr,44100);
 const tailValid=rhythmic&&p.preservedEntrance==='rhythmic-tail-foreground-v1'&&w?.method==='original-pcm-rhythm-ending-v1'&&w.tailPreserved===true&&
  [w.seconds,w.tailSeconds,w.lastOriginalOnset,w.maximumTailOnset].every(Number.isFinite)&&
  w.seconds>=4.5&&w.tailSeconds>=.65&&w.tailSeconds<=8&&Math.abs(w.seconds+w.tailSeconds-p.fade)<.001&&
  w.lastOriginalOnset>=0&&w.lastOriginalOnset<w.seconds&&w.maximumTailOnset>=0&&w.maximumTailOnset<.25&&w.onsetThreshold===.25&&
  t?.method==='unmodified-original-hpss-tail-v1'&&t.accepted===true&&t.sourceGainApplied===false&&t.searchedEntireTail===true&&
  [t.rhythmicSeconds,t.sourceTailThrough,t.tailSeconds,t.maximumTailOnset,t.bodyRmsMedian,t.maximumTailRms,t.maximumRelativeRms,r.rhythmicWindowSeconds].every(Number.isFinite)&&
  Math.abs(t.rhythmicSeconds-w.seconds)<.001&&Math.abs(r.rhythmicWindowSeconds-w.seconds)<.001&&
  Math.abs(t.sourceTailThrough-p.fade)<.001&&Math.abs(t.tailSeconds-w.tailSeconds)<.001&&
  t.maximumTailOnset>=0&&t.maximumTailOnset<.25&&t.onsetThreshold===.25&&t.bodyRmsMedian>=.003&&
  t.maximumTailRms>=0&&t.maximumRelativeRms>=0&&t.maximumRelativeRms<=.5&&t.relativeRmsCeiling===.5&&
  c.sampleRate===48000&&resampled?.method==='encoded-common-resampling-v1'&&resampled.sampleRate===44100&&resampled.assetSha256===c.sha256&&
  [resampled.samplePeak,resampled.oversampledPeak,resampled.oversampledOverlapPeak].every(Number.isFinite)&&
  resampled.samplePeak>0&&resampled.samplePeak<=.9992&&resampled.oversampledPeak<=1&&resampled.oversampledOverlapPeak<=.961&&
  rr?.method==='rendered-hpss-attacks-v1'&&rr.mode==='protected-tail-rhythm'&&rr.accepted===true&&
  [rr.matches,rr.agreement,rr.rmsSeconds,rr.firstHalfMatches,rr.secondHalfMatches,rr.downbeatRmsSeconds,rr.maximumDownbeatError,rr.rhythmicWindowSeconds].every(Number.isFinite)&&
  rr.matches>=8&&rr.agreement>=.9&&rr.agreement<=1&&rr.rmsSeconds>=0&&rr.rmsSeconds<=.04&&rr.firstHalfMatches>=3&&rr.secondHalfMatches>=3&&
  rr.downbeatsVerified===true&&rr.downbeatMatches===e.bars&&rr.downbeatRmsSeconds>=0&&rr.downbeatRmsSeconds<=.025&&rr.maximumDownbeatError<=.05&&
  Math.abs(rr.rhythmicWindowSeconds-w.seconds)<.001&&rr.tailEvidence?.accepted===true&&rr.tailEvidence.method==='unmodified-original-hpss-tail-v1'&&
  rr.tailEvidence.searchedEntireTail===true&&rr.tailEvidence.sourceGainApplied===false&&rr.tailEvidence.maximumTailOnset<.25&&rr.tailEvidence.maximumRelativeRms<=.5;
 const quiet=proof=>proof?.method==='spleeter-2stems-energy-v1'&&proof.clear===true&&
  [proof.start,proof.end,proof.maxVocalRms,proof.maxRelativeVocal].every(Number.isFinite)&&
  proof.maxVocalRms>=0&&proof.maxVocalRms<.004&&proof.maxRelativeVocal>=0&&proof.maxRelativeVocal<.08;
 const nativeReturnVoice=e?.incomingNativeReturn;
 const nativeReturnEnd=c?.nativeSplice?.nativeResumeSeconds+c?.nativeSplice?.returnEnd-c?.nativeRevealAt+.3;
 if(p?.nativeOriginalReturn===true&&(!Number.isFinite(nativeReturnEnd)||!quiet(nativeReturnVoice)||nativeReturnVoice.start!==0||
    nativeReturnVoice.end<nativeReturnEnd||Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<nativeReturnVoice.end))return null;
 const incomingQuiet=quiet(g)&&g.start===0&&g.end>=p.fade*p.tempo+.29&&
  !(Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<p.fade*p.tempo+.3);
 const outgoing=e?.outgoingWholeOverlap;
 const outgoingQuiet=e?.vocalOverlapPolicy==='instrumental-outgoing-v1'&&quiet(outgoing)&&
  outgoing.start<=p.begin-.29&&outgoing.end>=p.end-.001&&
  ![a.lastVoiceAt,a.lastLyricAt,...(a.lyricStarts||[])].some(t=>Number.isFinite(t)&&t>=p.begin-.3&&t<p.end+.1);
 const handoff=e?.vocalHandoff;
 const separated=e?.vocalOverlapPolicy==='separated-vocal-handoff-v1'&&
  handoff?.method==='original-pcm-separated-vocal-handoff-v1'&&handoff.marginSeconds===.3&&
  Number.isFinite(handoff.at)&&handoff.at>=.6&&handoff.at<=p.fade-.6&&
  quiet(handoff.outgoingQuietSuffix)&&quiet(handoff.incomingQuietPrefix)&&
  handoff.outgoingQuietSuffix.start<=p.begin+handoff.at-.299&&handoff.outgoingQuietSuffix.end>=p.end-.001&&
  handoff.incomingQuietPrefix.start===0&&handoff.incomingQuietPrefix.end>=(handoff.at+.299)*p.tempo&&
  ![a.lastVoiceAt,a.lastLyricAt,...(a.lyricStarts||[])].some(t=>Number.isFinite(t)&&t>=handoff.outgoingQuietSuffix.start&&t<p.end+.1)&&
  !(Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<handoff.incomingQuietPrefix.end);
 if(record?.version!==1||record.fromSha!==a?.sha||record.toSha!==b?.sha||
    ![record.sourceDuration,record.nextDuration].every(Number.isFinite)||Math.abs(record.sourceDuration-a.duration)>.1||Math.abs(record.nextDuration-b.duration)>.1||
    !structuralContentDecision(a,p).allowed||!incomingContentDecision(b,p).allowed||
    p.experimentalSharedTempo===true||p.sourceRate!=null||p.preservedFileTail!==true||p.structuralBeat!==true||(!strict&&!rhythmic&&!pickup)||p.metricalPickupWindow===true&&!pickup||p.nativeOriginalReturn===true&&!pickup||rhythmic&&!tailValid||pickup&&!pickupValid||
    (exact?!exactValid:r?.exactSilentSuffix!=null||r?.beatVerificationSeconds!=null)||
    (p.stretchProfile!=null&&(p.stretchProfile!=='transient-60-12-8-v1'||!incomingQuiet))||p.stretchProfile!==c?.stretchProfile||
    p.kind!=='beat'||p.nativeTailFullBeat!==true||p.preserveTail!==true||p.silenceTrim!==false||p.softTailTrim!==false||
    p.preservedEntrance!=null&&!['first-attack-033-v1','vocal-handoff-foreground-v1','rhythmic-tail-foreground-v1','metrical-pickup-033-v1'].includes(p.preservedEntrance)||
    p.preservedEntrance==='metrical-pickup-033-v1'&&!pickup||
    p.preservedEntrance==='vocal-handoff-foreground-v1'&&!separated||
    p.preservedEntrance==='rhythmic-tail-foreground-v1'&&!rhythmic||
    a.durationMismatch||b.durationMismatch||!Number.isFinite(dur)||Math.abs(dur-a.duration)>1.5||
    p.sourceSha!==a.sha||p.targetSha!==b.sha||p.entry!==0||p.vocalFadeSeconds!==0||p.gain!==1||
    ![p.begin,p.end,p.fade,p.tempo,p.measuredBeatCount,p.beatPulseAgreement,p.measuredPlacementError,p.grooveScore].every(Number.isFinite)||
    !pickup&&![p.fullOnsetFirst,p.fullOnsetSecond].every(Number.isFinite)||
    p.measuredPulseMode&&![p.fullPulseFirst,p.fullPulseSecond,p.fullPulseAttackSupport].every(Number.isFinite)||
    p.begin<26||p.fade<4.5||p.fade>16||Math.abs(p.end-a.duration)>.001||Math.abs(p.end-p.begin-p.fade)>.001||
    p.tempo<.95||p.tempo>1.05||p.entry+p.fade*p.tempo>b.duration-2||
    !Number.isInteger(p.measuredBeatCount)||p.measuredBeatCount<8||p.beatPulseAgreement<0||!pickup&&p.beatPulseAgreement<.9||p.beatPulseAgreement>1||p.measuredPlacementError<0||p.measuredPlacementError>(pickup?.020:.040)||p.grooveScore<.36||
    (!pickup&&(p.measuredPulseMode?(p.measuredBeatCount<12||p.beatPulseAgreement<.95||p.measuredPlacementError>.025||p.fullPulseFirst<5||p.fullPulseSecond<5||p.fullPulseAttackSupport<.9):
     p.fullOnsetFirst<.22||p.fullOnsetSecond<.22))||
    e?.version!==1||![2,4,8,16].includes(e.bars)||![3,4,5].includes(e.beatsPerBar)||
    ![e.sourcePhaseConfidence,e.targetPhaseConfidence,e.downbeatRms].every(Number.isFinite)||
    e.sourcePhaseConfidence<.8||e.targetPhaseConfidence<.8||e.sourcePhaseConfidence>1||e.targetPhaseConfidence>1||e.downbeatRms<0||e.downbeatRms>.025||
    !incomingQuiet&&!outgoingQuiet&&!separated||
    c?.sourceSha!==a.sha||c.targetSha!==b.sha||c.pitchPreserved!==true||c.timingVerified!==true||
    ![c.peak,c.overlapPeak,c.oversampledPeak,c.sourceReadThrough].every(Number.isFinite)||c.peak>.9991||c.overlapPeak>.961||c.oversampledPeak>1||
    Math.abs(c.sourceReadThrough-a.duration)>.1||c.outgoingEnvelope!=='unity-through-decoded-eof-v1'||
    c.rhythmVerified!==true||r?.method!=='rendered-hpss-attacks-v1'||r.accepted!==true||r.mode!==(pickup?'metrical-rhythmic':rhythmic?'protected-tail-rhythm':'full-pcm')||
    ![r.matches,r.agreement,r.rmsSeconds,r.firstHalfMatches,r.secondHalfMatches,r.downbeatRmsSeconds,r.maximumDownbeatError,r.downbeatMatches].every(Number.isFinite)||
    r.matches<8||r.agreement<0||!pickup&&r.agreement<.9||r.agreement>1||r.rmsSeconds<0||r.rmsSeconds>(pickup?.02:.04)||!pickup&&(r.firstHalfMatches<3||r.secondHalfMatches<3)||r.downbeatsVerified!==true||
    r.downbeatMatches!==e.bars||r.downbeatRmsSeconds>.025||r.maximumDownbeatError>.05)return null;
 if(!h||(h.percussiveIntro?!(h.tonalRatioMax<=.12&&h.tonalPeakMax<=.23&&h.measuredRmsMin>=.005&&h.frames>=6):
   h.compatibleKey?!(h.keyConfidence>=.70&&h.dissonanceMax<=.05&&h.rawDissonanceMax<=.45):!(h.average>=.78&&h.weakest>=.60)))return null;
 if(h.method==='pcm-key-with-quiet-frame-bound-v1'&&!(h.sharedTonalFrames>=6&&h.frames>=h.sharedTonalFrames&&
    h.quietInteractionMaximum===.05&&h.sourceGain===1&&h.incomingEnvelope===(p.preservedEntrance||'native-tail-sine-033-v1')))return null;
 return {...p};
}
// A separate sufficient condition for a natural, NON-beatmatched junction.
// All original source samples remain audible at their native gain to EOF;
// the SAME native incoming element is subsequently adopted, without a
// FLAC/MP3 splice, a seek or a decoder fitted offset. Never an iPhone cue.
function validateNativeCleanTailCue(record,p,a,b,dur){
 const e=p?.nativeCleanEvidence;
 const originalLevel=e?.method==='original-native-near-silent-tail-v3';
 const factored=originalLevel||e?.method==='original-native-near-silent-tail-v2';
 if(isIOS||!a||!b||a.durationMismatch||b.durationMismatch||record?.version!==1||
    record.fromSha!==a.sha||record.toSha!==b.sha||p?.sourceSha!==a.sha||p?.targetSha!==b.sha||
    ![record.sourceDuration,record.nextDuration,dur,a.duration,b.duration].every(Number.isFinite)||
    Math.abs(record.sourceDuration-a.duration)>.001||Math.abs(record.nextDuration-b.duration)>.001||Math.abs(dur-a.duration)>.1||
    p.nativeCleanTail!==true||p.kind!=='postlude'||p.measuredFullBeat!==false||p.metricalRhythmic!==false||p.structuralBeat!==false||
    p.composite!=null||p.entry!==0||p.tempo!==1||p.gain!==1||p.preserveTail!==true||p.nativeTailFullBeat!==true||p.silenceTrim!==false||
    ![p.begin,p.end,p.fade].every(Number.isFinite)||p.begin<26||p.fade<.5||p.fade>3||
    !Number.isFinite(p.targetDuration)||Math.abs(p.targetDuration-b.duration)>.001||
    Math.abs(p.end-a.duration)>.001||Math.abs(p.end-p.begin-p.fade)>.001||
    (!factored&&e?.method!=='original-native-near-silent-tail-v1')||e.sourceSha!==a.sha||e.targetSha!==b.sha||
    e.noDecoderSplice!==true||e.sourceUnityThroughEOF!==true||e.incomingUnityFromZero!==true||
    e.notHumanListening!==true||!Number.isFinite(e.eofLevelChangeDb)||!originalLevel&&Math.abs(e.eofLevelChangeDb)>3||
    ![e.begin,e.end].every(Number.isFinite)||Math.abs(e.begin-p.begin)>.000001||Math.abs(e.end-p.end)>.000001||
    e.introductionExposure?.method!=='rendered-introduction-band-masking-screen-v2'||e.introductionExposure.accepted!==true||
    e.introductionExposure.sourceSha!==a.sha||e.introductionExposure.targetSha!==b.sha||
    !Array.isArray(e.nativeMeasurements)||e.nativeMeasurements.length!==8)return null;
 const keys=new Set();
 for(const v of e.nativeMeasurements){
  const key=v.platform+'/'+v.browser+'/'+v.rate;keys.add(key);
  if(!['linux','darwin'].includes(v.platform)||!['chromium','webkit'].includes(v.browser)||![44100,48000].includes(v.rate)||
     ![v.sourceTailRmsMax,v.sourceTailPeak,v.targetNativeOverlapPeak,v.sourceDecodedOffset,v.sourceMediaOffset,v.targetDecodedOffset,v.targetMediaOffset].every(Number.isFinite)||
     v.sourceTailRmsMax<0||v.sourceTailRmsMax>.0001||v.sourceTailPeak<0||v.sourceTailPeak>.001||
     v.targetNativeOverlapPeak<.001||v.targetNativeOverlapPeak+v.sourceTailPeak>.96||
     !factored&&(v.targetDecodedOffset!==0||v.targetMediaOffset!==0)||
     ![0,e.sourceClock?.primingFrames/e.sourceClock?.sampleRate].includes(v.sourceDecodedOffset)||
     ![0,e.sourceClock?.primingFrames/e.sourceClock?.sampleRate].includes(v.sourceMediaOffset))return null;
 }
 if(keys.size!==8)return null;
 const c=e.sourceClock;
 if(c?.method!=='original-mp3-gapless-metadata-v1'||c.sourceSha!==a.sha||![44100,48000].includes(c.sampleRate)||
    ![c.rawFrames,c.decodedFrames,c.primingFrames,c.paddingFrames].every(Number.isInteger)||c.decodedFrames<c.sampleRate*26||
    c.primingFrames<0||c.primingFrames>c.sampleRate*.1||c.paddingFrames<0||c.paddingFrames>c.sampleRate*.1||
    c.rawFrames!==c.decodedFrames+c.primingFrames+c.paddingFrames||Math.abs(c.decodedFrames/c.sampleRate-a.duration)>.001)return null;
 if(factored){
  // V2 accepts only the two container-declared clocks, never a fitted lag.
  // The incoming element still plays at zero and is retained through EOF.
  const knownClock=(clock,sha,duration,measured,offset)=>{
   if(clock?.method!=='original-mp3-gapless-metadata-v1'||clock.sourceSha!==sha||![44100,48000].includes(clock.sampleRate)||
      ![clock.rawFrames,clock.decodedFrames,clock.primingFrames,clock.paddingFrames].every(Number.isInteger)||
      clock.decodedFrames<26*clock.sampleRate||clock.primingFrames<0||clock.paddingFrames<0||
      clock.primingFrames>clock.sampleRate*.1||clock.paddingFrames>clock.sampleRate*.1||
      clock.rawFrames!==clock.decodedFrames+clock.primingFrames+clock.paddingFrames||
      Math.abs(clock.decodedFrames/clock.sampleRate-duration)>.001||!Number.isFinite(measured))return false;
   const gapless=Math.abs(measured-clock.decodedFrames/clock.sampleRate)<=.002;
   const raw=Math.abs(measured-clock.rawFrames/clock.sampleRate)<=.002;
   return !(gapless&&raw&&clock.primingFrames>0)&&
    (gapless?offset===0:raw&&offset===clock.primingFrames/clock.sampleRate);
  };
  for(const v of e.nativeMeasurements){
   if(!Number.isFinite(v.channelRmsUpperBound)||v.channelRmsUpperBound<Math.SQRT2*v.sourceTailRmsMax-1e-15||v.channelRmsUpperBound>.0001||
      !knownClock(c,a.sha,a.duration,v.sourceDecodedDuration,v.sourceDecodedOffset)||
      !knownClock(c,a.sha,a.duration,v.sourceMediaDuration,v.sourceMediaOffset)||
      !knownClock(e.targetClock,b.sha,b.duration,v.targetDecodedDuration,v.targetDecodedOffset)||
      !knownClock(e.targetClock,b.sha,b.duration,v.targetMediaDuration,v.targetMediaOffset))return null;
  }
  // V3 compares the MIX with the unmodified incoming at the SAME EOF window.
  // A bass entrance already in the original is not an app gain discontinuity.
  // Triangle inequality bounds any added level change by the independently
  // measured outgoing peak. No larger arbitrary dB threshold or gain boost.
  const referenceValid=v=>{
   const r=v.originalLevelReference;
   if(r?.method!=='original-native-eof-relative-level-v1'||r.sourceSha!==a.sha||r.targetSha!==b.sha||r.halfWindowSeconds!==.5||
      ![r.originalBeforeRms,r.originalAfterRms,r.mixedBeforeRms,r.mixedAfterRms].every(x=>Number.isFinite(x)&&x>=.001))return false;
   const quietPeak=Math.max(...e.nativeMeasurements.map(m=>m.sourceTailPeak)),minimum=Math.min(r.originalBeforeRms,r.originalAfterRms);
   if(quietPeak>=minimum||Math.abs(r.mixedBeforeRms-r.originalBeforeRms)>quietPeak+1e-7||
      Math.abs(r.mixedAfterRms-r.originalAfterRms)>quietPeak+1e-7)return false;
   const original=20*Math.log10(r.originalAfterRms/r.originalBeforeRms),mixed=20*Math.log10(r.mixedAfterRms/r.mixedBeforeRms),
    bound=20*Math.log10((1+quietPeak/minimum)/(1-quietPeak/minimum));
   return Math.abs(v.eofLevelChangeDb-mixed)<=1e-6&&Math.abs(mixed-original)<=Math.min(3,bound+1e-5);
  };
  if(!Array.isArray(e.renderMeasurements)||e.renderMeasurements.length!==2||new Set(e.renderMeasurements.map(v=>v.sampleRate)).size!==2||
     e.renderMeasurements.some(v=>![44100,48000].includes(v.sampleRate)||v.sourceSha!==a.sha||v.targetSha!==b.sha||
      v.sourceUnityThroughEof!==true||v.incomingUnityFromZero!==true||v.entry!==0||v.tempo!==1||v.sourceGain!==1||v.incomingGain!==1||
      ![v.begin,v.end,v.samplePeak,v.overlapPeak,v.oversampledPeak,v.sourceReadThrough,v.eofLevelChangeDb].every(Number.isFinite)||
      Math.abs(v.begin-p.begin)>.000001||Math.abs(v.end-p.end)>.000001||Math.abs(v.sourceReadThrough-a.duration)>.001||
      v.samplePeak<0||v.samplePeak>.9991||v.overlapPeak<0||v.overlapPeak>.96||v.oversampledPeak<0||v.oversampledPeak>1||
      (originalLevel?!referenceValid(v):Math.abs(v.eofLevelChangeDb)>3)||v.introductionExposure?.method!=='rendered-introduction-band-masking-screen-v2'||v.introductionExposure.accepted!==true))return null;
  if(originalLevel&&Math.abs(e.eofLevelChangeDb-e.renderMeasurements.find(v=>v.sampleRate===48000).eofLevelChangeDb)>1e-6)return null;
 }
 return {...p};
}
function validateStructuralBeatCue(record,p,a,b,dur){
 if(p?.nativeCleanTail)return validateNativeCleanTailCue(record,p,a,b,dur);
 if(p?.preservedFileTail===true)return validatePreservedFileTailCue(record,p,a,b,dur);
 const e=p?.structuralEvidence;
 const strict=p?.measuredFullBeat===true&&p?.metricalRhythmic===false;
 const metrical=p?.measuredFullBeat===false&&p?.metricalRhythmic===true;
 const localVocalConflict=p&&[a?.lastVoiceAt,a?.lastLyricAt,...(a?.lyricStarts||[])].some(t=>
  Number.isFinite(t)&&t>=p.end-1.2&&t<p.end);
 if(!structuralContentDecision(a,p).allowed||!incomingContentDecision(b,p).allowed||record?.version!==1||record.fromSha!==a?.sha||record.toSha!==b?.sha||
    !p?.structuralBeat||(!strict&&!metrical)||p.kind!=="beat"||localVocalConflict||
    a.durationMismatch||b.durationMismatch||!Number.isFinite(dur)||Math.abs(dur-a.duration)>1.5||
    Math.abs(record.sourceDuration-a.duration)>.1||Math.abs(record.nextDuration-b.duration)>.1||
    p.sourceSha!==a.sha||p.targetSha!==b.sha||p.nativeTailFullBeat!==false||
    p.preserveTail!==false||p.silenceTrim!==false||
    ![p.begin,p.end,p.fade,p.entry,p.tempo,p.measuredPlacementError,p.grooveScore,p.measuredBeatCount,p.beatPulseAgreement].every(Number.isFinite)||
    p.begin<26||p.end>a.duration-.15||p.entry<0||p.entry+p.fade*p.tempo>b.duration-2||
    p.fade<4.5||p.fade>16||Math.abs(p.end-p.begin-p.fade)>.001||p.tempo<.95||p.tempo>1.05||
    !Number.isInteger(p.measuredBeatCount)||p.measuredBeatCount<8||p.measuredPlacementError<0||p.measuredPlacementError>.04||p.grooveScore<.36||p.beatPulseAgreement>1||
    (strict&&(p.beatPulseAgreement<.9||(p.measuredPulseMode?(p.measuredBeatCount<12||p.beatPulseAgreement<.95||p.measuredPlacementError>.025||p.fullPulseAttackSupport<.9):
      p.fullOnsetFirst<.22||p.fullOnsetSecond<.22)))||
    e?.version!==1||![4,8,16].includes(e.bars)||![3,4,5].includes(e.beatsPerBar)||
    ![e.sourcePhaseConfidence,e.targetPhaseConfidence,e.downbeatRms].every(Number.isFinite)||
    e.sourcePhaseConfidence<.8||e.sourcePhaseConfidence>1||e.targetPhaseConfidence<.8||e.targetPhaseConfidence>1||e.downbeatRms<0||e.downbeatRms>.04||
    e.simultaneousVocalFrames!==0||e.outgoingVocalTail?.clear!==true||
    e.outgoingVocalTail?.method!=="spleeter-2stems-energy-v1"||
    ![e.outgoingVocalTail.maxVocalRms,e.outgoingVocalTail.maxRelativeVocal].every(Number.isFinite)||
    e.outgoingVocalTail.maxVocalRms>=.004||e.outgoingVocalTail.maxRelativeVocal>=.08||
    p.vocalFadeSeconds!==.4||e.outgoingVocalTail.start>p.end-1.199||e.outgoingVocalTail.end<p.end-.001||
    !p.composite||p.composite.sourceSha!==a.sha||p.composite.targetSha!==b.sha||
    ![p.composite.overlapPeak,p.composite.peak,p.composite.oversampledPeak].every(Number.isFinite)||
    p.composite.pitchPreserved!==true||p.composite.timingVerified!==true||
    p.composite.overlapPeak>.961||p.composite.peak>.9991||p.composite.oversampledPeak>1)return null;
 const rendered=p.composite.postRenderRhythm;
 if(p.composite.rhythmVerified!==true||rendered?.method!=="rendered-hpss-attacks-v1"||rendered.accepted!==true||
    ![rendered.matches,rendered.rmsSeconds,rendered.agreement].every(Number.isFinite)||
    rendered.matches<8||rendered.rmsSeconds<0||rendered.rmsSeconds>(strict?.040:.020)||
    (strict&&(rendered.mode!=="full-pcm"||rendered.agreement<.90||rendered.firstHalfMatches<3||rendered.secondHalfMatches<3))||
    (metrical&&(rendered.mode!=="metrical-rhythmic"||!Array.isArray(rendered.sharedPerBar)||rendered.sharedPerBar.length!==e.bars||rendered.sharedPerBar.some(n=>n<2)))||
    (p.nativeRatePreferred===true&&p.tempo!==1)||
    (p.tempo!==1&&e.outgoingVoiceDuringEntry&&e.incomingLeadVocalGuard?.clear!==true))return null;
 if(metrical){
  const c=e.metricalCertificate;
  if(c?.method!=="shared-observed-attacks-plus-metrical-hypotheses-v1"||
    ![c.gridRms,c.gridMaximum,c.observedSharedRms,c.observedShared,c.minimumSharedPerBar,c.observedDownbeats,c.modelGridPoints].every(Number.isFinite)||
    c.gridRms<0||c.gridRms>.025||c.gridMaximum>.05||c.observedSharedRms<0||c.observedSharedRms>.020||
    c.observedShared<8||c.minimumSharedPerBar<2||c.observedDownbeats!==e.bars||
    c.modelGridPoints!==e.bars*e.beatsPerBar)return null;
 }
 const h=p.harmonicEvidence;
 if(!h||(h.percussiveIntro?!(h.tonalRatioMax<=.12&&h.tonalPeakMax<=.23&&h.measuredRmsMin>=.005&&h.frames>=6):
   h.compatibleKey?!(h.keyConfidence>=.70&&h.dissonanceMax<=.05&&h.rawDissonanceMax<=.45):
   !(h.average>=.78&&h.weakest>=.60)))return null;
 return {...p};
}
function pcmFittedTempo(outro,intro,oldBeat,nextBeat,nominal){
 const a=outro.beats.filter(t=>t>=oldBeat).slice(0,16),
  b=intro.beats.filter(t=>t>=nextBeat).slice(0,16),n=Math.min(a.length,b.length);
 if(n<8)return null;
 let xy=0,xx=0;
 for(let i=1;i<n;i++){
  const x=a[i]-oldBeat,y=b[i]-nextBeat;
  xy+=x*y;xx+=x*x;
 }
 const rate=xx>0?xy/xx:0;
 // Fit real local observations. The full-window fit below independently
 // rejects missing pulses, changing tempo and any poor residual phase.
 return rate>=.95&&rate<=1.05&&Math.abs(rate/nominal-1)<=.025?rate:null;
}
// Several observed pulse tracks may explain half/double-time or a local
// change. These are offline-only hypotheses, NEVER synthesized metronomes.
// Each proposed window still has to pass the unchanged independent fit.
function pcmBeatVariants(track,name){
 const part=pcmTransitionSection(track,name);
 if(!part)return [];
 const variants=[track];
 if(track.pcmTransition.version!==3||!Array.isArray(part.grids))return variants;
 for(const grid of part.grids.slice(0,6)){
  if(grid.method!=="local-onset"||!Number.isFinite(grid.bpm)||grid.bpm<55||grid.bpm>210||
     !Array.isArray(grid.beats)||grid.beats.length<8||grid.beats.length>250||
     !grid.beats.every((t,i)=>Number.isFinite(t)&&t>=part.start&&t<=part.end&&(!i||t>grid.beats[i-1]))||
     grid.beats.some(t=>Math.max(...[-.02,0,.02].map(d=>pcmContourAt(part,t+d)??0))<.25))continue;
  variants.push({...track,bpm:grid.bpm,pcmTransition:{...track.pcmTransition,
   [name]:{...part,beats:grid.beats}}});
 }
 return variants;
}
function measuredFullBeatBridge(a,b,dur){
 if(!a?.pcmTransition||!b?.pcmTransition)return indexedFullBeatBridge(a,b,dur);
 if(!beatBearingIntro(b,.39)||!Number.isFinite(Math.min(
   Number.isFinite(b.firstVoiceAt)?b.firstVoiceAt:Infinity,
   Number.isFinite(b.firstLyricAt)?b.firstLyricAt:Infinity)))return null;
 let best=null;
 for(const aa of pcmBeatVariants(a,"outro"))for(const bb of pcmBeatVariants(b,"intro")){
  const cue=pcmFullBeatWindowSearch(aa,bb,dur);
  if(cue&&(!best||cue.score>best.score))best=cue;
 }
 return best;
}
function pcmFullBeatWindowSearch(a,b,dur){
 if(!a||!b||a.durationMismatch||b.durationMismatch||
    !Number.isFinite(dur)||!Number.isFinite(a.duration)||
    Math.abs(dur-a.duration)>1.5||!Number.isFinite(a.last)||
    a.last>dur+.2||!beatBearingIntro(b,.39)||
    !Number.isFinite(a.bpm)||!Number.isFinite(b.bpm))return null;
 const nominal=a.bpm/b.bpm;
 if(nominal<.93||nominal>1.07)return null;
 const firstVoice=Math.min(Number.isFinite(b.firstVoiceAt)?b.firstVoiceAt:Infinity,
    Number.isFinite(b.firstLyricAt)?b.firstLyricAt:Infinity);
 if(!Number.isFinite(firstVoice))return null;
 const baseEntry=0,end=dur-.035;
 const outro=pcmTransitionSection(a,"outro"),intro=pcmTransitionSection(b,"intro");
 if(!outro||!intro)return null;
 // Missing vocal data never certifies a full-band instrumental intro.
 if(!Number.isFinite(firstVoice)||baseEntry<intro.start||end>outro.end)return null;
 // The actual overlapping sections determine harmony below. A whole-song
 // key must not veto a separately verified local modulation.
 let best=null;
 const entries=[baseEntry,...intro.beats.filter(t=>t>baseEntry+.1&&
  t<=Math.min(baseEntry+8,firstVoice-5.4))];
 for(const entry of entries){
 if(!incomingContentDecision(b,{entry}).allowed)continue;
 for(const oldBeat of outro.beats){
  if(oldBeat<end-16.0||oldBeat>end-3.0)continue;
  for(const nextBeat of intro.beats){
   if(nextBeat<entry||nextBeat>entry+1.1)continue;
   const fitted=pcmFittedTempo(outro,intro,oldBeat,nextBeat,nominal);
   const rates=[...new Set([nominal,fitted].filter(r=>Number.isFinite(r)&&r>=.95&&r<=1.05))];
   for(const rate of rates){
   const begin=oldBeat-(nextBeat-entry)/rate,fade=end-begin;
   if(begin<26||fade<4.5||fade>16||begin<outro.start||
      entry+fade*Math.max(1,rate)>intro.end||
      (firstVoice-entry)/Math.max(1,rate)<fade+.65)continue;
   // The complete original finishes at native EOF, including any vocal.
   // The incoming window must precede the known vocal/lyric boundary.
   // An LRC boundary is metadata, not an independent vocal-model result.
   const fit=pcmFullBeatFit(outro,intro,begin,entry,rate,fade);
   if(!fit)continue;
   const harmony=pcmFullHarmony(outro,intro,begin,entry,rate,fade)||
    (entry===0?pcmPreservedTailHarmony(outro,intro,begin,rate,fade):null);
   if(!harmony)continue;
   const quality=.45*fit.score+.35*(harmony.percussiveIntro?fit.ratio:
    harmony.compatibleKey?harmony.keyCompatibility:harmony.average)+.20*fit.ratio;
   const cue={kind:"beat",measuredFullBeat:true,fullBeatSearchVersion:2,
    sourceTempoBpm:a.bpm,targetTempoBpm:b.bpm,
    sourceSha:a.sha,targetSha:b.sha,measuredBeatBridge:true,
    measuredBeatPlacement:true,measuredOnsetGrid:true,
    begin,end,fade,entry,tempo:rate,gain:1,
    beatAnchor:oldBeat,nextBeat:nextBeat-entry,beatPeriod:60/a.bpm,nominalTempo:nominal,
    quietCertified:false,nativeTailFullBeat:true,preserveTail:true,softTailTrim:false,
    silenceTrim:false,
    trailing:Math.max(0,dur-end),safeOutroAt:begin,
    measuredPlacementError:fit.rms,beatPulseAgreement:fit.ratio,
    measuredBeatCount:fit.beats,grooveScore:fit.score,
    measuredPulseMode:fit.observedPulses,fullPulseFirst:fit.firstBeats,
    fullPulseSecond:fit.secondBeats,fullPulseAttackSupport:fit.attackSupport,
    fullOnsetCorrelation:fit.onset,
    beatGridScore:fit.ratio,fullOnsetFirst:fit.firstHalf,
    fullOnsetSecond:fit.secondHalf,harmonicScore:harmony.average,
    harmonicWeakest:harmony.weakest,percussiveIntro:!!harmony.percussiveIntro,
    introPcmVersion:b.pcmTransition.version,outroPcmVersion:a.pcmTransition.version,
    harmonicMode:harmony.percussiveIntro?"percussive-intro":harmony.compatibleKey?"compatible-key":"matched-chords",
    harmonicKeyFrom:harmony.keyFrom??null,harmonicKeyTo:harmony.keyTo??null,
    harmonicKeyConfidence:harmony.keyConfidence??null,
    harmonicDissonanceMax:harmony.dissonanceMax??null,
    harmonicRawDissonanceMax:harmony.rawDissonanceMax??null,
    introTonalRatioMax:harmony.tonalRatioMax??null,
    introTonalPeakMax:harmony.tonalPeakMax??null,
    introMeasuredRmsMin:harmony.measuredRmsMin??null,
    introTonalFrames:harmony.frames??null,score:Math.round(100*quality)};
   if(!best||quality>best.quality)best={quality,cue};
   }
  }
 }
 }
 return best?.cue||null;
}
function fullBeatCueCertified(a,b,cue){
 if(cue?.structuralBeat){
  const expected=indexedStructuralBeatBridge(a,b,a?.duration);
  return !!expected&&JSON.stringify(cue)===JSON.stringify(expected);
 }
 const expected=measuredFullBeatBridge(a,b,a?.duration);
 return !!expected&&cue.kind==="beat"&&cue.measuredFullBeat===true&&
  cue.sourceSha===a.sha&&cue.targetSha===b.sha&&
  cue.quietCertified===false&&cue.nativeTailFullBeat===true&&cue.preserveTail===true&&
  !cue.drumOnlyUnderlay&&!cue.vocalBeatUnderlay&&cue.percussiveIntro===expected.percussiveIntro&&
  cue.harmonicMode===expected.harmonicMode&&cue.measuredPulseMode===expected.measuredPulseMode&&
  cue.silenceTrim===false&&cue.softTailTrim===false&&
  Math.abs((cue.outputHeadroom??1)-(expected.outputHeadroom??1))<.0001&&
  ["begin","end","fade","entry","tempo","gain","beatAnchor","nextBeat","beatPeriod"].every(k=>
   Number.isFinite(cue[k])&&Math.abs(cue[k]-expected[k])<.001);
}

function earlyMatchedBar(a,b,dur){
 if(!a||!b||a.durationMismatch||b.durationMismatch||
    !Number.isFinite(a.duration)||
    !Number.isFinite(dur)||Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.last)||!Number.isFinite(a.bpm)||
    !Number.isFinite(b.bpm)||a.beatConfidence<.20||
    b.beatConfidence<.20||!beatBearingIntro(b,.45)||!Array.isArray(a.outroOnsetWindows)||
    !Array.isArray(b.introOnset)||b.introOnset.length!==96)return null;
 const speed=a.bpm/b.bpm;
 if(speed<.975||speed>1.025)return null;
 const knownLastLyric=Number.isFinite(a.lastLyricAt)?a.lastLyricAt:null;
 const knownLastVoice=Number.isFinite(a.lastVoiceAt)?a.lastVoiceAt:null;
 const scanned=!!(a.voiceModel&&Number.isFinite(a.voiceScannedEnd)&&
  a.voiceScannedEnd>=a.last-.75);
 const firstNextVoice=Math.min(
  Number.isFinite(b.firstVoiceAt)?b.firstVoiceAt:Infinity,
  Number.isFinite(b.firstLyricAt)?b.firstLyricAt:Infinity);
 if((knownLastLyric===null&&!scanned)||
    !Number.isFinite(firstNextVoice))return null;
 const key=camelotMatch(a,b);
 if(key.weight>=.14&&key.score<.58)return null;
 const period=60/a.bpm,entry=musicalIntroEntry(b),
  nextPhase=onsetGridPhase(b.introOnset,b.bpm);
 let winner=null;
 for(const win of a.outroOnsetWindows){
  if(!win||!Number.isFinite(win.start)||!Number.isFinite(win.end)||
     !Array.isArray(win.onset)||win.onset.length!==96||
     !Array.isArray(win.groove)||win.groove.length!==32||
     !hasReliableHarmony(win.notes)||Number(win.levelRatio)<.23||
     Math.abs(win.end-win.start-4)>.12||win.end>a.last-2)continue;
  const local={...a,outroOnset:win.onset,outroGroove:win.groove,
   outroFinalNotes:win.notes,outroPhraseNotes:win.notes,
   outroNotes:win.notes,outroTimeline:[]};
  const notes=similarNotes(local,b),drums=grooveAgreement(local,b);
  if(!drums||drums.score<.73||drums.correlation<.46||
     notes.focused<.79||notes.phrase<.70||
     (notes.alignment?.score>0&&notes.alignment.matches===false))continue;
  const pulseA=onsetPeriodicity(win.onset,a.bpm),
    pulseB=onsetPeriodicity(b.introOnset,b.bpm);
  if(!(pulseA>=.34&&pulseB>=.34))continue;
  // Similar tempo is not enough: measured kicks must dominate offbeat
  // events on BOTH independent waveforms over multiple pulses.
  const beatContrast=(values,phase,bpm)=>{
   const period=60/bpm,near=[],off=[];
   for(let t=phase;t<3.75;t+=period){
    const k=Math.round(t*24),m=Math.round((t+period*.5)*24);
    if(k>=1&&k<95&&m>=0&&m<96){
     near.push(Math.max(values[k-1]||0,values[k]||0,values[k+1]||0));
     off.push(Math.max(0,values[m]||0));
    }
   }
   return near.length>=3?
    near.reduce((x,y)=>x+y,0)/near.length-
    off.reduce((x,y)=>x+y,0)/off.length:-Infinity;
  };
  const phase=onsetGridPhase(win.onset,a.bpm);
  if(beatContrast(win.onset,phase,a.bpm)<.36||
     beatContrast(b.introOnset,onsetGridPhase(b.introOnset,b.bpm),b.bpm)<.36)
   continue;
  const beatAt=win.start+phase+
   Math.ceil((.55-phase)/period)*period;
  const end=Math.min(dur-.035,a.last+.06);
  // Two genuine MP3s can share precisely timed beats despite different
  // kick samples. Select phase from OBSERVED PCM timestamp sequences, not
  // from a similar-looking drum waveform or global BPM alone.
  const reliableLocalGrid=measuredLocalBeatGrid(
    win.measuredBeatTimes,a.bpm,win.start,win.end)&&
    measuredLocalBeatGrid(b.introBeatTimes,b.bpm,entry,entry+7);
  const observedPlacement=reliableLocalGrid?measuredBeatJoinCandidate(
    win.measuredBeatTimes,b.introBeatTimes,entry,speed,
    Math.max(win.start+.08,end-9.6),
    Math.min(win.end-.35,end-4.5),
    Math.max(win.start+.65,end-6.3)):null;
  const begin=observedPlacement?.begin??beatAt-nextPhase,
   fade=end-begin;
  const singing=Boolean(
    (knownLastLyric!==null&&knownLastLyric>begin-5.5)||
    (knownLastVoice!==null&&knownLastVoice>begin-4));
  // Incoming intro MUST contain only music for the whole overlap.
  // A known voice end permits an audible instrumental bed under singing.
  // With karaoke-only evidence, protect the entire native outgoing song:
  // it stays at full gain until its last measured audible instant.
  const voiceConfirmed=Boolean(scanned&&knownLastVoice!==null&&
    knownLastVoice>begin+.3&&knownLastVoice<=end-.65&&
    knownLastLyric!==null&&knownLastLyric<=end-2.5);
  const preserveUnknownVoice=Boolean(!scanned&&knownLastVoice===null&&
    knownLastLyric!==null&&knownLastLyric<=end-2.5&&
    dur-end<=.55);
  // File cues must be converted to wall time after entry and speed.
  // Use the fastest rate of the ramp, so slowing to 1x remains safe.
  const incomingVoiceAfter=(firstNextVoice-entry)/Math.max(1,speed);
  const vocalUnderlay=Boolean(singing&&
    (voiceConfirmed||preserveUnknownVoice)&&
    incomingVoiceAfter>=fade+.65);
  const vocalEndAt=voiceConfirmed?knownLastVoice:end-.06;
  if(!Number.isFinite(begin)||begin<26||fade<4.5||fade>9.6||
     begin<win.start-.2||begin>win.end-.35||end<a.last-.2||
     dur-end>12||incomingVoiceAfter<fade+.65||
     (a.protectedEnding===true&&!vocalUnderlay)||
     (singing&&!vocalUnderlay))continue;
  // Equal BPM and compatible chords alone do not prove a beatmatched
  // transition. Compare real PCM attacks at the shifted playback instant.
  let matchedRhythm=alignedEarlyOnsetAgreement(
    win.onset,b.introOnset,begin-win.start);
  // A different drum sound is not an off-beat song. Allow a strong
  // independent real-onset match only with EXTRA harmonic/phrase proof;
  // the existing vocal, accent and live decoder timing vetoes remain.
  if(!matchedRhythm&&notes.focused>=.86&&notes.phrase>=.78&&
     drums.score>=.79&&drums.correlation>=.55&&
     pulseA>=.42&&pulseB>=.42)
   matchedRhythm=alignedIndependentPulseAgreement(
     win.onset,b.introOnset,a.bpm,begin-win.start);
  // A verified PCM grid adds independent phase evidence. Promote the
  // source only if harmony, phrase notes and groove also agree; preserve
  // ALL existing outgoing-voice and incoming-vocal safety vetoes.
  const observedFit=observedPlacement?.fit;
  if(!matchedRhythm&&observedFit&&observedFit.verified>=4&&
     observedFit.total>=4&&observedFit.ratio>=.90&&
     observedFit.rms<=.055&&notes.focused>=.86&&
     notes.phrase>=.78&&drums.score>=.79&&
     drums.correlation>=.55&&pulseA>=.34&&pulseB>=.34)
   matchedRhythm={score:Math.min(1,observedFit.ratio-
     observedFit.rms),method:"observed-pcm-beat-timestamps"};
  // A reliable direct beat measurement can veto a visually similar
  // waveform: never certify a known off-grid full-band overlap.
  if(reliableLocalGrid&&!observedPlacement)continue;
  if(!matchedRhythm)continue;
  const barAccents=typeof djMeasuredBarAccents==="function"?
    djMeasuredBarAccents(win.onset,b.introOnset,b.bpm,begin-win.start):null;
  // When two independently accentuated bars disagree, don't force a
  // long crossfade merely because their individual kicks line up.
  if(barAccents?.reliable&&barAccents.score<.62)continue;
  const score=Math.round(100*(notes.focused*.32+
    notes.phrase*.18+drums.score*.24+matchedRhythm.score*.26));
  const cue={kind:"beat",begin,end,fade,entry,
   tempo:clamp(speed,.975,1.025),gain:1,score,
   grooveScore:drums.score,beatGridScore:Math.min(pulseA,pulseB),
   earlyOnsetAgreement:matchedRhythm.score,
   barAccentScore:barAccents?.reliable?barAccents.score:null,
   barAccentBeats:barAccents?.beats||0,
   phraseAlignmentScore:notes.alignment?.score??null,
   rhythmicGridJoin:true,earlyBeatJoin:true,measuredBeatBridge:true,
   earlyWindowStart:win.start,earlyWindowEnd:win.end,
   vocalBeatUnderlay:vocalUnderlay,
   vocalEndAt:vocalUnderlay?vocalEndAt:null,
   voiceConfirmedUnderlay:voiceConfirmed&&vocalUnderlay,
   vocalVerifiedBeat:voiceConfirmed&&vocalUnderlay,
   rhythmicUnderlay:vocalUnderlay,
   verifiedHarmonicBridge:true,quietCertified:!vocalUnderlay,preserveTail:true,
   safeOutroAt:vocalUnderlay?null:begin,softTailTrim:false,
   silenceTrim:a.confidentTail===true&&dur-a.last>=1.65,
   trailing:Math.max(0,dur-end),
   beatPeriod:period,beatAnchor:observedPlacement?.oldBeat??win.start+phase,
   nextBeat:observedPlacement?.nextBeat??nextPhase,
   measuredBeatPlacement:!!observedPlacement,
   measuredPlacementError:observedFit?.rms??null,
   measuredOnsetGrid:true};
  if(!winner||score>winner.score)winner=cue;
 }
 return winner;
}
function rhythmicReleaseBeatBridge(a,b,dur){
 const r=a?.dropRelease;
 if(!a||!b||!r||a.durationMismatch||b.durationMismatch||
    a.protectedEnding===true||!Number.isFinite(dur)||
    !Number.isFinite(a.duration)||Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.last)||!Number.isFinite(r.lastImpactAt)||
    !Number.isFinite(r.releaseAt)||!Number.isFinite(r.score)||
    !Number.isFinite(r.quietLevel)||r.score<.76||r.quietLevel>.18||
    r.releaseAt<r.lastImpactAt||a.last-r.lastImpactAt<1.15||
    a.last-r.lastImpactAt>4.5||a.last-r.releaseAt<.65||
    a.last-r.releaseAt>5||dur-a.last<-.2||dur-a.last>12||
    !hasImmediateMusicalIntro(b)||
    (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<2.6)||
    (Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<2.6))return null;
 const evidence=rhythmicGridEvidence(a,b);
 if(!evidence?.longCompatible||evidence.score<.77||
    onsetPairAgreement(a,b)?.certified!==true)return null;
 const period=60/a.bpm,entry=musicalIntroEntry(b);
 const introOffset=(Number.isFinite(b.safeIntroAt)?b.safeIntroAt:0)-entry;
 const nextBeat=introOffset+onsetGridPhase(b.introOnset,b.bpm);
 const beatAnchor=r.lastImpactAt-4+onsetGridPhase(a.outroOnset,a.bpm);
 if(!Number.isFinite(nextBeat)||!Number.isFinite(beatAnchor)||
    nextBeat<-.2||nextBeat>1.4)return null;
 // Select a final-bar outgoing beat with at least 1.1 seconds of
 // still-audible percussion; incoming first beat lands on that grid.
 const lastMatchingBeat=beatAnchor+
  Math.floor((r.lastImpactAt-1.20-nextBeat-beatAnchor)/period)*period;
 const begin=lastMatchingBeat-nextBeat;
 const end=Math.min(dur-.035,a.last+.06),fade=end-begin;
 if(!Number.isFinite(begin)||begin<25||fade<3.5||fade>6.2||
    begin>r.lastImpactAt-1.1||begin<r.lastImpactAt-4.25)return null;
 // LRC is a line START, not the end of the last sung syllable.
 // Even after the offline +6s last-line guard, use an additional
 // 6.5s of positive instrumental lead before granting full-band rhythm.
 const lyricSafe=Number.isFinite(a.lastLyricAt)&&
  a.lastLyricAt<=begin-6.5;
 const scannedSafe=!!(a.voiceModel&&Number.isFinite(a.voiceScannedEnd)&&
  a.voiceScannedEnd>=a.last-.75&&
  (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<=begin-3));
 if((!lyricSafe&&!scannedSafe)||
    (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>begin-6.5)||
    (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>begin-3))return null;
 const proposed={kind:"beat",begin,end,fade,entry,tempo:clamp(evidence.tempo,.975,1.025),
  gain:1,score:Math.round(evidence.score*100),grooveScore:evidence.groove,
  beatGridScore:evidence.score,rhythmicGridJoin:true,
  measuredRhythmicRelease:true,measuredBeatBridge:true,
  verifiedHarmonicBridge:true,quietCertified:true,preserveTail:true,
  safeOutroAt:begin,softTailTrim:false,
  silenceTrim:a.confidentTail===true&&dur-a.last>=1.65,
  trailing:Math.max(0,dur-end),beatPeriod:period,beatAnchor,nextBeat,
  measuredOnsetGrid:true};
 // Do not advertise a beat that the playback certifier would reject.
 // Real MP3 audits found a small number of visually plausible cues
 // with mismatched playable beat windows, despite the old onset check.
 if(typeof desktopBeatPairCertified==="function"&&
    !desktopBeatPairCertified(a,b,proposed))return null;
 return proposed;
}
function verifiedRhythmicGridBridge(a,b,dur){
 const evidence=rhythmicGridEvidence(a,b);
 if(!evidence||!Number.isFinite(a.duration)||
    Math.abs(a.duration-dur)>1.5||!Number.isFinite(a.last)||
    a.last<27||!hasImmediateMusicalIntro(b))return null;
 const edge=Number.isFinite(a.dropRelease?.lastImpactAt)?
    Math.min(a.last,a.dropRelease.lastImpactAt+.20):a.last;
 const end=Math.min(dur-.04,a.last+.05);
 if(end-edge>.40||end<27||dur-end>13||
    (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>end-5)||
    (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>end-6)||
    (Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<1.8)||
    (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<1.8))
  return null;
 const endingVoiceProven=Boolean(
   Number.isFinite(a.lastLyricAt)&&a.lastLyricAt<=end-10||
   a.voiceModel&&Number.isFinite(a.voiceScannedEnd)&&
   a.voiceScannedEnd>=end-1&&
   (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<=end-7));
 // The original is still audible through the measured short snap.
 // A loud protected closing hit is not by itself evidence of singing:
 // keep it intact, and restrict any unverified junction to a short preview.
 const long=endingVoiceProven&&a.protectedEnding!==true&&evidence.longCompatible;
 const entry=musicalIntroEntry(b),period=60/a.bpm;
 const beatAnchor=edge-4+onsetGridPhase(a.outroOnset,a.bpm);
 const nextBeat=(Number.isFinite(b.safeIntroAt)?b.safeIntroAt:0)+
   onsetGridPhase(b.introOnset,b.bpm)-entry;
 // The beat is scheduled in advance, rather than delayed after the fade
 // already began. The short preroll compensates for real browser tick lag.
 const maxAudible=long?3.98:1.20,minAudible=long?3.5:.65;
 const earliest=end-maxAudible;
 const phase=((beatAnchor-earliest-nextBeat)%period+period)%period;
 const beatTime=earliest+phase;
 const audible=end-beatTime;
 if(audible<minAudible-.001||audible>maxAudible+.001)return null;
 const begin=beatTime-.14,fade=end-begin;
 if(begin<25||begin<edge-4.25||fade<.60)return null;
 return {kind:long?"beat":"snap",begin,end,fade,entry,
  tempo:clamp(evidence.tempo,.975,1.025),gain:1,
  score:Math.round(evidence.score*100),grooveScore:evidence.groove,
  beatGridScore:evidence.score,rhythmicGridJoin:true,
  measuredBeatBridge:true,verifiedMicroBeat:true,
  verifiedHarmonicBridge:long,voiceVerifiedMicroBridge:long,
  preserveTail:true,rhythmicUnderlay:!long,vocalVerifiedBeat:long,
  quietCertified:long,safeOutroAt:long?begin:null,
  silenceTrim:!!(a.confidentTail&&dur-a.last>=1.65),
  softTailTrim:false,trailing:Math.max(0,dur-end),
  beatPeriod:period,beatAnchor,nextBeat,measuredOnsetGrid:true};
}

// After a full REAL vocal scan, a short beat join is possible even when
// the long-form chord progression is not a perfect match. Preserve the
// outgoing final note; a missing voice measurement is never proof of safety.
function verifiedInstrumentalSnap(a,b,dur){
 if(!a||!b||a.durationMismatch||b.durationMismatch||
    !Number.isFinite(a.duration)||Math.abs(a.duration-dur)>1.5||
    !a.voiceModel||!Number.isFinite(a.voiceScannedEnd)||
    !Number.isFinite(a.last)||!Number.isFinite(a.bpm)||
    !Number.isFinite(b.bpm)||a.beatConfidence<.17||b.beatConfidence<.17||
    b.introDrive<.43||!hasReliableHarmony(a.outroFinalNotes)||
    !hasReliableHarmony(b.introAttackNotes))return null;
 const end=clamp(a.last+.045,26,dur-.035);
 if(end<26||dur-end>13||!certifiedMixBoundary(a,dur,end)||
    a.voiceScannedEnd<end-.75)return null;
 if((Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>end-5)||
    (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>end-5)||
    (Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<1.5)||
    (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<1.5))return null;
 const ratio=[.5,1,2].map(scale=>a.bpm/(b.bpm*scale))
  .reduce((best,r)=>Math.abs(Math.log2(r))<Math.abs(Math.log2(best))?r:best);
 if(ratio<.965||ratio>1.035)return null;
 const notes=similarNotes(a,b),groove=grooveAgreement(a,b);
 const key=camelotMatch(a,b);
 if(!groove||groove.score<.65||!Number.isFinite(notes.focused)||
    !Number.isFinite(notes.phrase)|| (key.weight>.14&&key.score<.30))
  return null;
 // A shorter, beat-grid-length join needs reliable boundary chords rather
 // than identical multi-bar progressions. A *weaker* harmonic match is only
 // accepted with stronger measured drums AND a compatible known key.
 const clearPhrase=notes.focused>=.78&&notes.phrase>=.68&&
  (notes.matches||(notes.alignment?.score||0)>=.68);
 const verifiedGroove=groove.score>=.79&&notes.focused>=.69&&
  notes.phrase>=.55&&
  ((notes.alignment?.score||0)>=.57||
   (key.weight>=.14&&key.score>=.90));
 if(!clearPhrase&&!verifiedGroove)return null;
 const fade=clamp(1.5*60/a.bpm,.62,1.04),begin=end-fade;
 if(begin<20)return null;
 const entry=Number.isFinite(b.safeIntroAt)?clamp(b.safeIntroAt,0,18):0;
 return {kind:"snap",begin,end,entry,fade,tempo:clamp(ratio,.97,1.03),
  gain:a.level&&b.level?clamp(a.level/b.level,.87,1.13):1,
  score:Math.round((notes.score??notes.focused)*100),
  grooveScore:groove.score,measuredBeatBridge:true,
  voiceVerifiedMicroBridge:true,preserveTail:true,
  verifiedMicroBeat:clearPhrase||verifiedGroove,
  quietCertified:false,softTailTrim:false,
  silenceTrim:!!(a.confidentTail&&dur-a.last>=1.65),
  trailing:Math.max(0,dur-end),safeOutroAt:null,
  beatPeriod:60/a.bpm,beatAnchor:Number.isFinite(a.beatAnchor)?a.beatAnchor:end,
  nextBeat:Number.isFinite(b.introBeat)?b.introBeat-entry:null};
}
 // A measured late-bar bridge: no absolute silence is needed.
 // Real librosa confidence clusters around .24; .30 filtered almost everything.
 function measuredBeatBridge(a,b,dur){
  if(!a||!b||a.durationMismatch||b.durationMismatch||
     !Number.isFinite(a.duration)||Math.abs(a.duration-dur)>1.5||
     a.beatConfidence<.18||b.beatConfidence<.18||
     !beatBearingIntro(b,.30)||a.protectedEnding===true||
     !hasReliableHarmony(a.outroFinalNotes)||!hasReliableHarmony(b.introAttackNotes))
   return null;
  const speeds=[.5,1,2].map(k=>a.bpm/(b.bpm*k));
  const ratio=speeds.reduce((x,y)=>Math.abs(Math.log2(x))<Math.abs(Math.log2(y))?x:y);
  if(!Number.isFinite(ratio)||ratio<.955||ratio>1.045)return null;
  const groove=grooveAgreement(a,b),notes=similarNotes(a,b);
  // A matching BPM or a moderate chord-similarity score is NOT a DJ
  // match. On the Nov 3 video, 153->8 had the same BPM but conflicting
  // chords: alignment.matches=false, phrase=.46, groove=.74. Reject it.
  const key=camelotMatch(a,b);
  const keyCompatible=key.weight<.10||key.score>=.52;
  const chordSequence=notes.alignment?.matches===true;
  const staticException=!notes.alignment&&notes.matches===true&&
   notes.focused>=.91&&notes.phrase>=.87;
  const longMusicalMatch=Boolean(keyCompatible&&groove?.score>=.80&&
   notes.matches===true&&notes.focused>=.79&&notes.phrase>=.68&&
   (chordSequence||staticException));
  // Real final drums and the opening chord can match even when a
  // long three-point chord progression does not. Such a boundary only
  // earns a SHORT blend, never a 4-second fade or an early trim.
  const measuredBoundary=Boolean(notes.alignment&&
   Number(notes.alignment.score)>=.73&&
   Number(notes.alignment.weakest)>=.50&&
   Number(notes.focused)>=.77&&Number(notes.phrase)>=.66&&
   groove?.score>=.80);
  const exceptionalEdge=notes.focused>=.91&&
   notes.phrase>=.86&&groove?.score>=.88;
  const shortMusicalMatch=Boolean(keyCompatible&&groove?.score>=.78&&
   notes.focused>=.74&&notes.phrase>=.63&&
   (chordSequence||measuredBoundary||exceptionalEdge||
    (!notes.alignment&&notes.matches===true)));
  if(!longMusicalMatch&&!shortMusicalMatch)return null;
  const end=clamp((Number.isFinite(a.last)?a.last:dur)+.055,25,dur-.035);
  if(end<26||dur-end>13||!certifiedMixBoundary(a,dur,end)||
     (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>end-7)||
     (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>end-4.6)||
     (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<2.6)||
     (Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<2.6))return null;
  const voiceProof=Boolean((Number.isFinite(a.lastLyricAt)&&a.lastLyricAt<=end-9)||
     (a.voiceModel&&a.voiceScannedEnd>=end-1&&
      (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<=end-6.5)));
  const safe=voiceProof&&longMusicalMatch;
  const snapFade=clamp(1.75*60/a.bpm,.63,1.10);
  const fade=safe?3.95:snapFade,begin=end-fade;
  const entry=Number.isFinite(b.safeIntroAt)?clamp(b.safeIntroAt,0,18):0;
  const trim=Boolean(a.confidentTail&&dur-a.last>=1.65);
  return {entry,begin,end,fade,kind:safe?"beat":"snap",tempo:clamp(ratio,.97,1.03),
   gain:a.level&&b.level?clamp(a.level/b.level,.87,1.13):1,
   score:Math.round((notes.score||notes.focused)*100),
   grooveScore:groove.score,measuredBeatBridge:true,
   preserveTail:true,quietCertified:safe,safeOutroAt:safe?begin:null,
   verifiedHarmonicBridge:longMusicalMatch,verifiedMicroBeat:shortMusicalMatch,
   silenceTrim:trim,softTailTrim:false,trailing:trim?dur-end:0,
   beatPeriod:60/a.bpm,beatAnchor:Number.isFinite(a.beatAnchor)?a.beatAnchor:end,
   nextBeat:Number.isFinite(b.introBeat)?b.introBeat-entry:null};
 }
// A four-second average can claim a strong intro even when its FIRST
// bars are nearly silent. Such a preview creates the audible hole seen
// in the 22:30 screen recordings. Certify the point where we actually play.

function musicalIntroEntry(b){
 const saved=Number.isFinite(b?.safeIntroAt)?clamp(b.safeIntroAt,0,18):0;
 // A quiet pickup remains part of the recording. A level/drive threshold
 // is not proof of digital silence and cannot authorize omitting it.
 const proof=b?.musicalContent?.leadingDigitalSilence;
 return proof&&proof.sourceSha===b?.sha&&proof.method==='original-stereo-peak-prefix-v1'&&proof.sampleRate>=44100&&
  Number.isFinite(proof.through)&&proof.through>=saved&&Number.isFinite(proof.maximumPeak)&&proof.maximumPeak<=.0001?saved:0;
}
// This is a short two-pulse overlap, not a claim of identical full phrases.
// The incoming music enters under the complete outgoing audio boundary.
// The closing instrumental beat can be mixed WHILE audible. Protected
// endings are preserved, not treated as digital silence to be skipped.
// Missing vocal metadata NEVER implies a voice-free finale.
function rhythmicFullTailJoin(a,b,dur){
 if(!a||!b||a.durationMismatch||b.durationMismatch||
    !Number.isFinite(a.duration)||Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.last)||
    (a.last<dur-1.6&&!(a.confidentTail===true&&dur-a.last<=12))||
    !Number.isFinite(a.bpm)||!Number.isFinite(b.bpm)||
    a.beatConfidence<.16||b.beatConfidence<.16||
    !beatBearingIntro(b,.43)||
    !hasReliableHarmony(a.outroFinalNotes)||
    !hasReliableHarmony(b.introAttackNotes)||
    (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>=a.last-5)||
    (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>=a.last-6)||
    (Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<2)||
    (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<2))return null;
 const ratio=[.5,1,2].map(k=>a.bpm/(b.bpm*k)).reduce(
  (best,v)=>Math.abs(Math.log2(v))<Math.abs(Math.log2(best))?v:best);
 if(!Number.isFinite(ratio)||ratio<.95||ratio>1.05)return null;
 const groove=grooveAgreement(a,b),notes=similarNotes(a,b);
 if(!groove||groove.score<.77||
    !Number.isFinite(notes.focused)||notes.focused<.50||
    !Number.isFinite(notes.phrase)||notes.phrase<.35)return null;
 const key=camelotMatch(a,b);
 const percussiveOnly=key.weight>=.14&&key.score<.40;
 if(percussiveOnly&&!(groove.score>=.89&&notes.focused>=.76&&
   notes.phrase>=.64))return null;
 if(!notes.matches&&!(groove.score>=.85&&notes.focused>=.72&&
    notes.phrase>=.60&&(!notes.alignment||notes.alignment.matches||
      (notes.focused>=.91&&notes.phrase>=.86))))return null;
 const trimmed=Boolean(a.confidentTail===true&&
    dur-a.last>=1.65&&dur-a.last<=12);
 const end=trimmed?Math.min(dur-.035,a.last+.07):dur-.035;
 const lyricSafe=Number.isFinite(a.lastLyricAt)&&a.lastLyricAt<=end-9;
 const scanned=Boolean(a.voiceModel&&Number.isFinite(a.voiceScannedEnd)&&
    a.voiceScannedEnd>=end-.8&&
    (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<=end-6));
 const verified=Boolean((lyricSafe||scanned)&&groove.score>=.82&&
    notes.focused>=.72&&notes.phrase>=.56&&
    (!key.weight||key.score>=.48));
 // Longer beat-to-beat crossfade only for a certified instrumental outro.
 // Otherwise the next kick enters at low volume over just 2-3 beats,
 // with the outgoing music fully audible until very close to its ending.
 const fade=verified?clamp(7*60/a.bpm,3.1,4.5):
    clamp(1.8*60/a.bpm,.62,1.05);
 const begin=end-fade;
 if(begin<25)return null;
 const entry=musicalIntroEntry(b);
 return {kind:verified?"beat":"snap",begin,end,fade,entry,
   tempo:clamp(ratio,.97,1.03),
   gain:a.level&&b.level?clamp(a.level/b.level,.87,1.13):1,
   score:Math.round(notes.focused*100),grooveScore:groove.score,
   rhythmicUnderlay:true,percussiveOnly,measuredBeatBridge:true,preserveTail:true,
   vocalVerifiedBeat:verified,verifiedMicroBeat:true,
   verifiedHarmonicBridge:verified&&notes.matches===true,
   silenceTrim:trimmed,softTailTrim:false,quietCertified:false,
   trailing:trimmed?dur-end:0,safeOutroAt:null,
   beatPeriod:60/a.bpm,beatAnchor:Number.isFinite(a.beatAnchor)?a.beatAnchor:end,
   nextBeat:Number.isFinite(b.introBeat)?b.introBeat-entry:null};
}
// Desktop continuity when a strict musical match is unavailable.
// Never claim this as a matched beat; keep the outgoing song audible
// nearly to its natural ending, while the next song rises below it.
// Beat-grid aligned SUBDUED preview: preserves the complete outgoing
// sound, uses two measured periodic pulses and checks the incoming chords.
// Never claim identical drums and never cut an uncertain sung ending.
function measuredPulseUnderlay(a,b,dur){
 if(!a||!b||a.durationMismatch||b.durationMismatch||
    !Number.isFinite(a.duration)||Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.last)||a.last<28||
    !(a.last>=dur-1.6||(a.confidentTail&&dur-a.last<=12))||
    !Number.isFinite(a.bpm)||!Number.isFinite(b.bpm)||
    a.beatConfidence<.19||b.beatConfidence<.19||
    !beatBearingIntro(b,.39)||
    (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>=a.last-6)||
    (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>=a.last-4.5)||
    (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<2)||
    (Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<2))return null;
 const ratio=a.bpm/b.bpm;
 if(ratio<.97||ratio>1.03)return null;
 const pa=onsetPeriodicity(a.outroOnset,a.bpm);
 const pb=onsetPeriodicity(b.introOnset,b.bpm);
 if(!Number.isFinite(pa)||!Number.isFinite(pb)||pa<.18||pb<.18||
    (typeof onsetPairAgreement==="function"&&
     onsetPairAgreement(a,b)?.certified!==true))return null;
 const notes=similarNotes(a,b),g=grooveAgreement(a,b),key=camelotMatch(a,b);
 if(!g||g.score<.77||g.correlation<.54||
    !Number.isFinite(notes.focused)||notes.focused<.72||
    !Number.isFinite(notes.phrase)||notes.phrase<.55||
    (key.weight>=.14&&key.score<.55))return null;
 const end=Math.min(dur-.035,a.last+.055);
 const fade=Math.max(.62,Math.min(1.04,1.65*60/a.bpm));
 const begin=end-fade;
 if(begin<28||end>dur||end<=begin)return null;
 const edge=a.dropRelease?
  Math.min(a.last,a.dropRelease.lastImpactAt+.20):a.last;
 const lastGridStart=Math.max(0,edge-4);
 const firstGridStart=Number.isFinite(b.safeIntroAt)?b.safeIntroAt:0;
 const entry=musicalIntroEntry(b);
 const trim=a.confidentTail===true&&dur-a.last>=1.65;
 return {kind:"snap",pulseUnderlay:true,rhythmicUnderlay:true,
  measuredBeatBridge:true,preserveTail:true,verifiedMicroBeat:true,
  begin,end,fade,entry,tempo:ratio,gain:1,
  quietCertified:false,safeOutroAt:null,silenceTrim:trim,
  trailing:trim?dur-end:0,
  score:Math.round(notes.focused*100),grooveScore:g.score,
  pulseConfidence:Math.min(pa,pb),beatPeriod:60/a.bpm,
  beatAnchor:lastGridStart+onsetGridPhase(a.outroOnset,a.bpm),
  nextBeat:firstGridStart+onsetGridPhase(b.introOnset,b.bpm)-entry};
}
// A short Safari fade only in CERTIFIED digital silence, never over music.
function iphoneSilentTailBridge(a,b,dur){
 if(!isIOS||!a||!b||a.durationMismatch||b.durationMismatch||
    a.protectedEnding===true||a.confidentTail!==true||
    !Number.isFinite(a.duration)||Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.last)||a.last<26||
    dur-a.last<1.65||dur-a.last>12||
    !hasImmediateMusicalIntro(b)||
    (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>=a.last-.75)||
    (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>=a.last-.75))return null;
 const begin=a.last+.28,fade=Math.min(1.55,dur-.20-begin);
 const end=begin+fade;
 if(fade<.65||end>dur-.19||begin<26)return null;
 return {kind:"soft",begin,end,fade,entry:musicalIntroEntry(b),
  tempo:1,gain:1,score:null,quietCertified:true,
  certifiedSilentBridge:true,mobileSilentBridge:true,
  preserveTail:true,safeOutroAt:begin,silenceTrim:true,
  trailing:dur-end,softTailTrim:false};
}
// Only a measured DIGITALLY SILENT outro can host a new song whose
// harmony differs: this is continuity, never claimed as beat matching.
function desktopSilentTailBridge(a,b,dur){
 if(isIOS||!a||!b||a.durationMismatch||b.durationMismatch||
    a.protectedEnding===true||a.confidentTail!==true||
    !Number.isFinite(a.duration)||Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.last)||a.last<26||dur-a.last<2.4||
    !hasImmediateMusicalIntro(b))return null;
 if((Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>=a.last-.75)||
    (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>=a.last-.75))
  return null;
 const begin=a.last+.32,fade=.95,end=begin+fade;
 if(end>dur-.25)return null;
 return {kind:"soft",begin,end,fade,entry:musicalIntroEntry(b),
  tempo:1,gain:1,score:null,quietCertified:true,
  certifiedSilentBridge:true,preserveTail:true,
  safeOutroAt:begin,silenceTrim:true,trailing:dur-end,
  softTailTrim:false};
}
// A decoded full MP3 can have a musically completed ending but residual
// low-level room tone. Only fade after its LAST measured musical event.
// Never count this as beat matching or as verified DIGITAL silence.
// Start the next intro ON the final measured rhythmic impact, rather
// than waiting for the quieter postlude or the MP3's encoded silence.
// This is a guarded, restrained beat-synced relay, NOT a verified harmonic
// beatmatch. The outgoing final note remains audible through its decay.
function desktopFinalImpactRelay(a,b,dur){
 const r=a?.dropRelease;
 if(isIOS||!a||!b||a.durationMismatch||b.durationMismatch||
    a.protectedEnding===true||!Number.isFinite(dur)||
    !Number.isFinite(a.duration)||Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.last)||!Number.isFinite(r?.lastImpactAt)||
    !Number.isFinite(r?.releaseAt)||!Number.isFinite(r?.score)||
    !Number.isFinite(r?.quietLevel)||r.score<.69||r.quietLevel>.30||
    r.releaseAt<r.lastImpactAt||a.last-r.lastImpactAt<1.4||
    a.last-r.lastImpactAt>4.5||a.last-r.releaseAt<1.2||
    a.last-r.releaseAt>4.5||dur-a.last<2||dur-a.last>12||
    a.beatConfidence<.18||b.beatConfidence<.16||
    !Number.isFinite(a.bpm)||!Number.isFinite(b.bpm)||
    !beatBearingIntro(b,.43)||
    !Array.isArray(b.introOnset)||b.introOnset.length!==96||
    r.lastImpactAt<26||
    (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>r.lastImpactAt-6)||
    (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>r.lastImpactAt-5)||
    (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<1.4)||
    (Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<1.4))return null;
 const knownInstrumental=Boolean(
   Number.isFinite(a.lastLyricAt)&&a.lastLyricAt<=r.lastImpactAt-6||
   a.voiceModel&&Number.isFinite(a.voiceScannedEnd)&&
   a.voiceScannedEnd>=a.last-.75&&
   (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<=r.lastImpactAt-5));
 if(!knownInstrumental)return null;
 const ratio=[.5,1,2].map(k=>a.bpm/(b.bpm*k))
  .reduce((x,y)=>Math.abs(Math.log2(x))<Math.abs(Math.log2(y))?x:y);
 if(!Number.isFinite(ratio)||ratio<.945||ratio>1.055)return null;
 const drums=grooveAgreement(a,b);
 if(!drums||!Number.isFinite(drums.score)||drums.score<.66)return null;
 const period=60/a.bpm,phase=onsetGridPhase(b.introOnset,b.bpm);
 if(!Number.isFinite(phase)||phase<0||phase>period)return null;
 const begin=r.lastImpactAt-phase,end=Math.min(dur-.035,a.last+.075);
 const fade=end-begin;
 if(begin<26||fade<1.4||fade>4.6||end<=r.releaseAt+.75)return null;
 return {kind:"soft",begin,end,fade,entry:musicalIntroEntry(b),
  tempo:1,gain:1,score:null,grooveScore:drums.score,
  measuredFinalImpact:true,finalImpactAt:r.lastImpactAt,
  quietCertified:false,preserveTail:true,silenceTrim:false,
  softTailTrim:false,trailing:0,safeOutroAt:begin,
  beatPeriod:period,beatAnchor:r.lastImpactAt,nextBeat:phase};
}
function desktopMeasuredPostludeBridge(a,b,dur){
 const r=a?.dropRelease;
 if(isIOS||!a||!b||a.durationMismatch||b.durationMismatch||
    a.protectedEnding===true||a.confidentTail===true||
    !Number.isFinite(dur)||!Number.isFinite(a.duration)||
    Math.abs(a.duration-dur)>1.5||!Number.isFinite(a.last)||
    a.last<26||dur-a.last<3.5||dur-a.last>12||
    !hasImmediateMusicalIntro(b)||Number(b.introDrive)<.20||
    !r||!Number.isFinite(r.lastImpactAt)||!Number.isFinite(r.releaseAt)||
    r.releaseAt<r.lastImpactAt||!Number.isFinite(r.score)||
    r.score<.70||!Number.isFinite(r.quietLevel)||r.quietLevel>.30||
    a.last-r.releaseAt<1.65||a.last-r.releaseAt>5.5||
    (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>=a.last-6)||
    (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>=a.last-5))return null;
 // A quiet scanned release is not a proof of silence when nobody has
 // checked the final singing. LRC or a recent voice scan must certify it.
 const knownInstrumental=Boolean(
   (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt<a.last-6)||
   (a.voiceModel&&Number.isFinite(a.voiceScannedEnd)&&
    a.voiceScannedEnd>=a.last-1&&
    (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<a.last-5)));
 if(!knownInstrumental)return null;
 const begin=a.last+.34,fade=Math.min(1.65,dur-begin-.45),end=begin+fade;
 if(begin<26||fade<1.05||end>dur-.40)return null;
 return {kind:"soft",begin,end,fade,entry:musicalIntroEntry(b),
  tempo:1,gain:1,score:null,preserveTail:true,
  measuredPostludeBridge:true,quietCertified:true,safeOutroAt:begin,
  silenceTrim:true,trailing:dur-end,softTailTrim:false};
}
function continuityFallback(a,b,actualDuration){
 const dur=Number(actualDuration);
 if(isIOS||!Number.isFinite(dur)||dur<26||
    a?.durationMismatch===true||
    (Number.isFinite(a?.duration)&&Math.abs(a.duration-dur)>1.5))return null;
 // An indexed song whose ending is NOT certified silent must keep
 // playing through its native onended event, rather than fade over an
 // unrelated intro and silently discard its last notes.
 if(a&&Number.isFinite(a.duration)&&
    !(a.confidentTail===true&&Number.isFinite(a.last)&&
      dur-a.last>=1.65&&dur-a.last<=12))return null;
 const last=Number(a?.last);
 const trimmed=Boolean(a?.confidentTail===true&&Number.isFinite(last)&&
    dur-last>=1.65&&dur-last<=12&&a?.protectedEnding!==true&&
    (!Number.isFinite(a?.lastVoiceAt)||a.lastVoiceAt<last-.75)&&
    (!Number.isFinite(a?.lastLyricAt)||a.lastLyricAt<last-.75));
 const end=trimmed?Math.min(dur-.18,last+.15):dur-.18;
 const fade=end>34?2.55:1.55;
 return {kind:"continuity",continuityFallback:true,
   begin:end-fade,end,fade,entry:b?musicalIntroEntry(b):0,
   tempo:1,gain:1,preserveTail:true,quietCertified:false,
   score:null,grooveScore:null,
   silenceTrim:trimmed,trailing:trimmed?dur-end:0,
   safeOutroAt:null};
}
// A quiet opening can still carry measured beats: global introDrive is
// relative to the ENTIRE song, so a strong later chorus skews it down.
// Trust the 4-second PCM onset signature only when both halves contain
// actual transients recurring near the measured BPM. This is NOT a
// beatmatch certificate; all downstream harmonic and vocal gates remain.
function measuredQuietRhythmicIntro(b){
 if(!b||!Number.isFinite(b.introDrive)||b.introDrive<.11||
    !Number.isFinite(b.first)||!Number.isFinite(b.bpm)||
    !Number.isFinite(b.beatConfidence)||b.beatConfidence<.16||
    !Array.isArray(b.introOnset)||b.introOnset.length!==96||
    !b.introOnset.every(Number.isFinite))return false;
 const entry=Number.isFinite(b.safeIntroAt)?Math.max(0,Math.min(18,b.safeIntroAt)):0;
 if(b.first-entry>1.05||b.first<entry-.15)return false;
 const pattern=b.introOnset,sorted=[...pattern].sort((a,b)=>a-b);
 const floor=sorted[19],span=sorted[93]-floor;
 if(!Number.isFinite(span)||span<.50)return false;
 const gate=floor+span*.50;
 let early=0,late=0;
 for(let i=0;i<96;i++){
  if(pattern[i]<=gate)continue;
  if(i<48)early++;else late++;
 }
 if(early<2||late<2)return false;
 const pulse=onsetPeriodicity(pattern,b.bpm);
 return Number.isFinite(pulse)&&pulse>=.25;
}
function hasImmediateMusicalIntro(b){
 if(!b)return false;
 const rhythmicQuiet=measuredQuietRhythmicIntro(b);
 if(Number.isFinite(b.introDrive)&&b.introDrive<.33&&!rhythmicQuiet)
  return false;
 const entry=musicalIntroEntry(b);
 // A verified digital-silence trim is fine. Never treat a delayed
 // atmospheric introduction as if it contained beat at time zero.
 if(Number.isFinite(b.first)&&b.first-entry>1.3)return false;
 const groove=b.introGroove;
 if(Array.isArray(groove)&&groove.length===32){
  const mean=arr=>arr.reduce((s,v)=>s+v,0)/arr.length;
  const early=mean(groove.slice(0,8)),later=mean(groove.slice(8,24));
  // Measured drums in BOTH PCM halves outweigh an RMS-only first-bar
  // penalty. If there is no independently measured pulse, keep veto.
  if(early<-.85&&later-early>.85&&!rhythmicQuiet)return false;
 }
 return true;
}
// Global energy is relative to the loudest part of the complete recording.
// Measured attacks across both halves of a quiet intro may qualify for
// BEAT analysis; they never bypass harmony, voice or beat-grid certificates.
function beatBearingIntro(b,minimumDrive=.43){
 if(!b||!hasImmediateMusicalIntro(b))return false;
 if(!Number.isFinite(b.introDrive))return false;
 return b.introDrive>=minimumDrive||measuredQuietRhythmicIntro(b);
}
// A safe ending alone does not prove two songs belong in the same mix.
// Require harmonic, rhythmic and tempo compatibility for every audible overlap.
function musicallyCompatibleOverlay(a,b,cue){
 if(!cue)return false;
 if(cue.nativeCleanTail)return !!validateNativeCleanTailCue(a?.structuralBeatPlans?.[b?.sha],cue,a,b,a?.duration);
 if(cue.measuredFullBeat===true||cue.structuralBeat===true)return fullBeatCueCertified(a,b,cue);
 if(cue.measuredReleaseHandoff===true){
  const p=measuredMusicalTailUnderlay(a,b,a?.duration);
  return !!p&&cue.kind==="underlay"&&cue.preserveTail===true&&
    cue.tempo===1&&cue.silenceTrim===false&&
    Math.abs(p.begin-cue.begin)<.085&&Math.abs(p.end-cue.end)<.085&&
    Math.abs(p.releaseLastMusicalAt-cue.releaseLastMusicalAt)<.085;
 }
 if(cue.tempoFreeRelease===true){
  const p=tempoFreeReleaseBridge(a,b,a?.duration);
  return !!p&&cue.kind==="soft"&&cue.preserveTail===true&&
   Math.abs(p.begin-cue.begin)<.085&&
   Math.abs(p.end-cue.end)<.085&&cue.tempo===1;
 }
 if(cue.measuredReleaseLeadIn===true){
  // Never trust a fabricated release flag: redo every audio/lyric gate.
  const valid=desktopMeasuredReleaseLeadIn(a,b,a?.duration);
  return !!valid&&cue.kind==="soft"&&cue.preserveTail===true&&
    Math.abs(valid.begin-cue.begin)<.085&&
    Math.abs(valid.end-cue.end)<.085&&
    Math.abs(valid.releaseLastMusicalAt-cue.releaseLastMusicalAt)<.085;
 }
 if(cue.postMusicalTailUnderlay===true){
  const expected=lowEnergyPostludeLeadIn(a,b,a?.duration);
  return !!expected&&cue.kind==="postlude"&&
   Math.abs(expected.begin-cue.begin)<.085&&
   Math.abs(expected.end-cue.end)<.085;
 }
 if(cue.neutralAmbientUnderlay===true){
  // The old fallback consumed several native seconds after only a filtered,
  // <=9% teaser, then sought past that unverified introduction. Preserve
  // entry zero through the existing native/quiet-tail handoff instead.
  return false;
 }
 if(cue.measuredWindowUnderlay===true){
  const p=measuredWindowRhythmUnderlay(a,b,a?.duration);
  return !!p&&cue.kind==="underlay"&&
   cue.independentLowBand===p.independentLowBand&&
   (cue.independentLowBand!==true||
    Math.abs(cue.independentOnsetScore-p.independentOnsetScore)<.01)&&
   cue.underlayVolume<=p.underlayVolume+.001&&
   Math.abs(p.begin-cue.begin)<.085&&Math.abs(p.end-cue.end)<.085&&
   p.drumOnlyUnderlay===true;
 }
 if(cue.subduedRhythmicUnderlay===true){
  const p=subduedRhythmicIntro(a,b,a?.duration);
  return !!p&&cue.kind==="underlay"&&
   p.drumOnlyUnderlay===cue.drumOnlyUnderlay&&
   Math.abs(p.begin-cue.begin)<.085&&Math.abs(p.entry-cue.entry)<.085;
 }
 if(cue.kind==="cut"||cue.fade===0)return true;
 if(!a||!b||a.durationMismatch||b.durationMismatch||
    !hasImmediateMusicalIntro(b))return false;
 // No audible old chords overlap the new intro in a measured silent tail.
 if(cue.certifiedSilentBridge===true&&cue.kind==="soft"){
  return (!isIOS||cue.mobileSilentBridge===true)&&a.confidentTail===true&&
   a.protectedEnding!==true&&Number.isFinite(a.last)&&
   Number.isFinite(a.duration)&&Number.isFinite(cue.begin)&&
   Number.isFinite(cue.end)&&cue.begin>=a.last+.25&&
   cue.end<=a.duration-.19&&cue.fade>=.65&&cue.fade<=1.70&&
   (!Number.isFinite(a.lastLyricAt)||a.lastLyricAt<a.last-.75)&&
   (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<a.last-.75);
 }
 // A bounded rhythmic final-impact join only. Recalculate the full
 // certificate on actual audio metadata, not merely on the cue flag.
 if(cue.measuredFinalImpact===true){
  const p=desktopFinalImpactRelay(a,b,a.duration);
  return !!p&&Math.abs(p.begin-cue.begin)<.085&&
   Math.abs(p.end-cue.end)<.085&&
   Math.abs(p.finalImpactAt-cue.finalImpactAt)<.025;
 }
 // Verified postlude: the blend starts after the final musical event.
 // The outgoing recording can still contain quiet room tone, not a beat.
 if(cue.measuredPostludeBridge===true&&cue.kind==="soft"){
  const r=a.dropRelease;
  return !isIOS&&a.confidentTail!==true&&a.protectedEnding!==true&&
   Number.isFinite(a.duration)&&Number.isFinite(a.last)&&
   a.duration-a.last>=3.5&&a.duration-a.last<=12&&
   r&&r.score>=.70&&r.quietLevel<=.30&&
   Number.isFinite(r.releaseAt)&&Number.isFinite(r.lastImpactAt)&&
   r.releaseAt>=r.lastImpactAt&&
   a.last-r.releaseAt>=1.65&&a.last-r.releaseAt<=5.5&&
   cue.begin>=a.last+.30&&cue.end<=a.duration-.40&&
   cue.fade>=1.05&&cue.fade<=1.65&&
   (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<a.last-5)&&
   (!Number.isFinite(a.lastLyricAt)||a.lastLyricAt<a.last-6)&&
   (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt<a.last-6||
    a.voiceModel&&Number.isFinite(a.voiceScannedEnd)&&
    a.voiceScannedEnd>=a.last-1&&
    (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<a.last-5))&&
   hasImmediateMusicalIntro(b);
 }
 // A genuine, verified LOW-ENERGY release supports a neutral fade.
 // It is NOT equivalent to matching BPM or beats.
 if(cue.neutralRelease===true&&cue.quietCertified===true&&
    cue.kind==="soft"){
  // Recheck the identical PCM-derived, voice-safe decay certificate used
  // by the planner. The old second gate silently demanded a stronger
  // threshold (.82/.12) than the planner (.78/.15), discarding the safe
  // short fade and causing a normal hard handoff on most eligible pairs.
  // This is only a quiet, neutral fade; never a certified beatmatch.
  // Isolated test engines sometimes load just this function and not the
  // planner. Keep their original strict compatibility guard intact.
  if(typeof certifiedNeutralBridge==="function"){
   const verified=certifiedNeutralBridge(a,b,a.duration);
   if(verified&&Math.abs(verified.begin-cue.begin)<.085&&
      Math.abs(verified.end-cue.end)<.085&&
      Math.abs(verified.fade-cue.fade)<.085)
    return true;
  }else{
   const release=a.dropRelease;
   if(release&&a.protectedEnding!==true&&
      Number(release.score)>=.82&&Number(release.quietLevel)<=.12&&
      Number.isFinite(release.releaseAt)&&Number.isFinite(a.last)&&
      cue.begin>=release.releaseAt+.35&&cue.end<=a.last+.25&&
      (!Number.isFinite(a.lastLyricAt)||a.lastLyricAt<=cue.begin-4)&&
      (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<=cue.begin-2.5))
    return true;
  }
 }
 if(["beat","snap","phrase"].includes(cue.kind)||cue.measuredBeatBridge||
    cue.rhythmicUnderlay||cue.strongBeatBridge)
  return isIOS?iphoneBeatPairCertified(a,b,cue):desktopBeatPairCertified(a,b,cue);
 if(!["soft","fade","rise","quiet","continuity"].includes(cue.kind))return false;
 const bpmA=Number(a.bpm),bpmB=Number(b.bpm);
 if(!(bpmA>0&&bpmB>0)||Number(a.beatConfidence)<.14||
    Number(b.beatConfidence)<.14)return false;
 const ratios=[.5,1,2].map(k=>bpmA/(bpmB*k));
 const ratio=ratios.reduce((x,y)=>Math.abs(Math.log2(x))<Math.abs(Math.log2(y))?x:y);
 if(!Number.isFinite(ratio)||ratio<.95||ratio>1.05)return false;
 const notes=similarNotes(a,b);
 if(!Number.isFinite(notes?.focused)||!Number.isFinite(notes?.phrase))return false;
 if(notes.alignment?.score>0&&notes.alignment.matches===false)return false;
 if(!(notes.matches===true||(notes.focused>=.78&&notes.phrase>=.66&&
     (!notes.alignment||notes.alignment.score<=0))))return false;
 const key=camelotMatch(a,b),drums=grooveAgreement(a,b);
 if(key?.weight>=.14&&key.score<.55)return false;
 return !!drums&&Number.isFinite(drums.score)&&drums.score>=.60;
}
// Align the audible mix to the real local kick grid, rather than the
// strongest transient anywhere in the last 16 seconds (or intro 12s).
// The stored onset windows cover the final 4s of musical sound and
// first 4s after verified digital intro silence.
function synchronizeBeatCue(a,b,cue){
 // A verified rhythmic-grid plan has already chosen its musical entry and
 // exact beat, including an adjusted safeIntroAt. Recomputing from the
 // original unmodified analysis shifts the beat phase by the intro skip.
 if(cue?.measuredFullBeat===true||cue?.structuralBeat===true||cue?.rhythmicGridJoin===true||cue?.earlyBeatJoin===true)return cue;
 // Isolated legacy test harnesses may load only the planning functions.
 // The shipped player always includes the real onset validator.
 if(typeof onsetPairAgreement!=="function"||
    typeof onsetGridPhase!=="function")return cue;
 if(!cue||!["beat","snap","phrase"].includes(cue.kind)||
    (cue.rhythmicGridJoin!==true&&onsetPairAgreement(a,b)?.certified!==true)||
    !Number.isFinite(a?.last)||!Number.isFinite(a?.bpm)||
    !Number.isFinite(b?.bpm)||!(a.bpm>0)||!(b.bpm>0))return cue;
 const edge=Number.isFinite(a.dropRelease?.lastImpactAt)?
  Math.min(a.last,a.dropRelease.lastImpactAt+.20):a.last;
 const introStart=Number.isFinite(b.safeIntroAt)?b.safeIntroAt:0;
 const outPhase=onsetGridPhase(a.outroOnset,a.bpm);
 const inPhase=onsetGridPhase(b.introOnset,b.bpm);
 if(!Number.isFinite(outPhase)||!Number.isFinite(inPhase))return cue;
 return {...cue,beatPeriod:60/a.bpm,
  beatAnchor:edge-4+outPhase,
  nextBeat:introStart+inPhase-(Number(cue.entry)||0),
  measuredOnsetGrid:true};
}
// Low-volume rhythmic entrance: NOT a certified beatmatch.
// Original vocal and final instrument must remain audible until native EOF.
// Examine measured 4-second OUTRO windows, rather than requiring the
// only usable rhythm to occur in the last four seconds. A short, filtered
// percussion bed can start 5-9s before the final audible sound, even when
// full-band harmony/voice overlap has NOT been proved. Do not duck or
// seek over the outgoing vocal. Never call this a certified beatmatch.
// A 2:1 or 1:2 BPM relationship can be a real double/half-time groove.
// Compare actual audio pulses at each track's own tempo, and align on
// the slower common beat; never apply a 2x playback-rate stretch.
function measuredTempoRelation(a,b){
 const x=Number(a?.bpm),y=Number(b?.bpm);
 if(!(x>=55&&x<=210&&y>=55&&y<=210))return null;
 const chosen=[.5,1,2].map(scale=>({scale,ratio:x/(y*scale)}))
  .sort((p,q)=>Math.abs(Math.log2(p.ratio))-
   Math.abs(Math.log2(q.ratio)))[0];
 // Allow up to 3.5% only when BOTH tracks have a reliable PCM beat grid.
 // Wider tempo corrections without measured beats would drift audibly.
 const measured= a?.beatGrid?.reliable===true&&b?.beatGrid?.reliable===true&&
   Array.isArray(a?.outroOnsetWindows)&&a.outroOnsetWindows.length>0&&
   Array.isArray(b?.introBeatTimes)&&b.introBeatTimes.length>=5;
 const lower=measured?.965:.975,upper=measured?1.035:1.025;
 if(!chosen||chosen.ratio<lower||chosen.ratio>upper)return null;
 return {...chosen,period:Math.max(60/x,60/y)};
}
// Verify beat regularity at the actual 4-second junction, not only from
// an entire song that might contain tempo changes or long breakdowns.
// Timestamps are real PCM beat positions, not synthesized pulse guesses.
// This does NOT claim a downbeat, vocal absence or harmonic compatibility.
function measuredLocalBeatGrid(times,bpm,start,end){
 if(!Array.isArray(times)||times.length<5||
    ![bpm,start,end].every(Number.isFinite)||bpm<55||bpm>210||
    end-start<2.1)return false;
 const beats=times.filter(t=>Number.isFinite(t)&&t>=start-.08&&
   t<=end+.08).sort((a,b)=>a-b);
 if(beats.length<5||beats[beats.length-1]-beats[0]<2.0)return false;
 const target=60/bpm,errors=[];
 for(let i=1;i<beats.length;i++){
  const gap=beats[i]-beats[i-1];
  // A flurry of hi-hats or one repeated timestamp is NOT several beats.
  if(gap<target*.70||gap>target*1.30)return false;
  errors.push(Math.abs(gap-target));
 }
 if(errors.length<4)return false;
 const sorted=errors.slice().sort((a,b)=>a-b);
 const median=sorted[Math.floor(sorted.length/2)];
 return median<=target*.11&&
    errors.filter(e=>e<=target*.18).length/errors.length>=.75;
}
// Compare repeated, REAL beat timestamps near a candidate join; no
// inference of bar downbeats unless separately measured.
function measuredPulseAlignment(outgoing,incoming,begin,entry,ratio){
 if(!Array.isArray(outgoing)||!Array.isArray(incoming)||
    outgoing.length<3||incoming.length<3)return null;
 const a=outgoing.filter(Number.isFinite).sort((x,y)=>x-y);
 const b=incoming.filter(Number.isFinite).sort((x,y)=>x-y);
 if(a.length<3||b.length<3||!Number.isFinite(begin)||
    !Number.isFinite(entry)||!Number.isFinite(ratio)||ratio<=0)return null;
 // Incoming timestamp converted to playback wall time.
 const candidates=b.map(t=>begin+(t-entry)/ratio);
 let verified=0,total=0,squared=0,lastMatched=-1;
 for(const t of candidates){
  if(t<begin-.1||t>begin+3.7)continue;
  // A rapid cluster of hi-hat/onset detections cannot each reuse the
  // SAME outgoing kick to impersonate several agreeing beats. Align
  // one-to-one, in time order, with the actual measured PCM pulses.
  let nearest=-1,error=Infinity;
  for(let i=lastMatched+1;i<a.length;i++){
   const delta=Math.abs(a[i]-t);
   if(delta<error){error=delta;nearest=i}
   if(a[i]>t+.095)break;
  }
  total++;
  if(nearest>=0&&error<=.095){
   lastMatched=nearest;verified++;squared+=error*error;
  }
 }
 return total>=3?{total,verified,ratio:verified/total,
  rms:verified?Math.sqrt(squared/verified):Infinity}:null;
}
// Both recordings contain independently tracked real PCM beat timestamps.
// Find an actual OUTGOING↔INCOMING beat coincidence by choosing the start
// time; never require identical drum timbres or invent a bar/downbeat label.
// This certifies phase on a short LOW-PASS preview, not full-band DJ quality.
function measuredBeatJoinCandidate(outgoing,incoming,entry,ratio,lower,upper,preferred){
 if(!Array.isArray(outgoing)||!Array.isArray(incoming)||
    outgoing.length<4||incoming.length<4||
    ![entry,ratio,lower,upper,preferred].every(Number.isFinite)||
    ratio<=0||ratio<.94||ratio>1.06||upper<=lower)return null;
 const a=outgoing.filter(Number.isFinite).sort((x,y)=>x-y),
  b=incoming.filter(Number.isFinite).sort((x,y)=>x-y);
 const heads=b.filter(x=>x>=entry-.08&&x<=entry+2.1).slice(0,7);
 let winner=null;
 for(const oldBeat of a){
  if(oldBeat<lower-.05||oldBeat>upper+2.2)continue;
  for(const nextBeat of heads){
   const begin=oldBeat-(nextBeat-entry)/ratio;
   if(begin<lower||begin>upper)continue;
   const fit=measuredPulseAlignment(a,b,begin,entry,ratio);
   if(!fit||fit.total<3||fit.verified<3||
      fit.ratio<.85||fit.rms>.075)continue;
   // Prefer a deliberate entry near the measured window's leading beat,
   // but never trade away a substantially better multi-beat alignment.
   const quality=fit.ratio-.9*fit.rms-
     Math.abs(begin-preferred)*.014+
     Math.min(fit.verified,6)*.002;
   if(!winner||quality>winner.quality)winner={
    begin,quality,fit,oldBeat,nextBeat:nextBeat-entry};
  }
 }
 return winner;
}
// A one-to-one beat timestamp fit can occur even for two very different
// drum patterns. Compare the ACTUAL PCM-derived onset contour at the
// precise local 4s window and incoming file entry, with <=42ms tolerance.
// This is only evidence for a faint, low-pass preview, not full-band DJ.
function measuredLowBandOnsetAgreement(outro,intro,beginOffset,entryOffset,rate){
 if(!Array.isArray(outro)||!Array.isArray(intro)||
    outro.length!==96||intro.length!==96||
    !outro.every(Number.isFinite)||!intro.every(Number.isFinite)||
    ![beginOffset,entryOffset,rate].every(Number.isFinite)||
    beginOffset<0||beginOffset>2.8||entryOffset<-.10||
    rate<.965||rate>1.035)return null;
 let best=null;
 for(const lag of [-1,0,1]){
  const x=[],y=[];
  for(let i=0;i<75;i++){
   const oldAt=Math.round((beginOffset+i/24)*24);
   const newAt=Math.round((entryOffset+i*rate/24)*24)+lag;
   if(oldAt>=96||newAt>=96)break;
   if(oldAt<0||newAt<0)continue;
   x.push(Math.max(0,outro[oldAt]));
   y.push(Math.max(0,intro[newAt]));
  }
  if(x.length<48)continue;
  const correlation=(from,to)=>{
   let ax=0,ay=0,xx=0,yy=0,xy=0;
   const n=to-from;
   for(let k=from;k<to;k++){ax+=x[k];ay+=y[k]}
   ax/=n;ay/=n;
   for(let k=from;k<to;k++){
    const a=x[k]-ax,b=y[k]-ay;
    xx+=a*a;yy+=b*b;xy+=a*b;
   }
   return xx>=.45&&yy>=.45?xy/Math.sqrt(xx*yy):null;
  };
  const middle=Math.floor(x.length/2),
   whole=correlation(0,x.length),
   first=correlation(0,middle),second=correlation(middle,x.length);
  if(!Number.isFinite(whole)||!Number.isFinite(first)||
     !Number.isFinite(second))continue;
  if(!best||whole>best.score)best={score:whole,first,second,
   lagMs:lag*1000/24,frames:x.length};
 }
 return best&&best.score>=.36&&best.first>=.10&&best.second>=.10?
  best:null;
}
function measuredWindowRhythmUnderlay(a,b,dur){
 if(!a||!b||a.durationMismatch||b.durationMismatch||
    !Number.isFinite(dur)||!Number.isFinite(a.duration)||
    Math.abs(a.duration-dur)>1.5||!Number.isFinite(a.last)||
    a.last<32||dur-a.last>10||dur-a.last<-.2||
    !Number.isFinite(a.bpm)||!Number.isFinite(b.bpm)||
    Number(a.beatConfidence)<.19||Number(b.beatConfidence)<.19||
    !Array.isArray(a.outroOnsetWindows)||
    !Array.isArray(b.introOnset)||b.introOnset.length!==96||
    !hasImmediateMusicalIntro(b)||Number(b.introDrive)<.43)return null;
 const cadence=measuredTempoRelation(a,b);
 if(!cadence)return null;
 const ratio=cadence.ratio;
 const introPeriod=onsetPeriodicity(b.introOnset,b.bpm);
 const incoming=independentPulseTrain(b.introOnset,b.bpm);
 // Strong independent beat proof is ideal. A merely PERIODIC real PCM
 // signal may be used only for a filtered, 10%-volume kick underlay,
 // never to certify full-band rhythm or to shorten the outgoing song.
 if(!(incoming?.score>=.72||introPeriod>=.36))return null;
 const entry=musicalIntroEntry(b);
 // Do not knowingly launch a sung intro under the existing song.
 const firstVoice=Math.min(
  Number.isFinite(b.firstVoiceAt)?b.firstVoiceAt:Infinity,
  Number.isFinite(b.firstLyricAt)?b.firstLyricAt:Infinity);
 if(firstVoice-entry<2.6)return null;
 const period=cadence.period,
  nextPhase=onsetGridPhase(b.introOnset,b.bpm);
 const key=camelotMatch(a,b);
 // The low-pass preview needs real bass energy when measured. This
 // cannot certify an instrumental intro or the absence of vocals.
 if(Number.isFinite(b.introBassRatio)&&b.introBassRatio<.085)return null;
 let best=null;
 for(const win of a.outroOnsetWindows){
  if(!win||!Number.isFinite(win.start)||!Number.isFinite(win.end)||
     Math.abs(win.end-win.start-4)>.13||
     win.start<a.last-15.2||win.end>a.last-1.6||
     Number(win.levelRatio)<.28||
     !Array.isArray(win.onset)||win.onset.length!==96||
     !Array.isArray(win.groove)||win.groove.length!==32)continue;
  const windowPeriod=onsetPeriodicity(win.onset,a.bpm);
  const pulse=independentPulseTrain(win.onset,a.bpm);
  if(!(pulse?.score>=.72||windowPeriod>=.36))continue;
  const local={...a,outroOnset:win.onset,outroGroove:win.groove,
   outroFinalNotes:win.notes,outroPhraseNotes:win.notes,outroNotes:win.notes,
   outroTimeline:[]};
  const g=grooveAgreement(local,b);
  if(!g)continue;
  const notes=similarNotes(local,b);
  // A normal rhythmic underlay still needs compatible chords and groove.
  // An *independently measured* four-beat coincidence can instead earn a
  // very quiet, low-pass-only preview: it is never a full-band beatmatch.
  if(!Number.isFinite(notes.focused)||!Number.isFinite(notes.phrase)||
     notes.focused<.10||notes.phrase<.08||
     (key.weight>=.14&&key.score<.25))continue;
  const normallyCompatible=g.score>=.65&&g.correlation>=.30&&
    notes.focused>=.33&&notes.phrase>=.23&&
    (key.weight<.14||key.score>=.47);
  let beatAnchor=win.start+
   (pulse?.phase??onsetGridPhase(win.onset,a.bpm));
  // A phrase boundary several bars from the end should get its OWN
  // measured cue, not a fictional beat extrapolated from the last four
  // seconds. Every selected begin stays inside its measured window.
  const desired=Math.max(win.start+.55,
   Math.min(a.last-7.6,win.end-1.55));
  const verifiedGrid=measuredLocalBeatGrid(
   win.measuredBeatTimes,a.bpm,win.start,win.end)&&
   measuredLocalBeatGrid(b.introBeatTimes,b.bpm,entry,entry+7);
  const placed=verifiedGrid?measuredBeatJoinCandidate(
   win.measuredBeatTimes,b.introBeatTimes,entry,ratio,
   Math.max(win.start+.25,a.last-11.9),
   Math.min(win.end-1.10,a.last-4.65),desired):null;
  // A >2.5% tempo correction must use independently tracked PCM beats;
  // it may never rely on the estimated onset phase of a generic track.
  const widerTempo=ratio<.975||ratio>1.025;
  if(widerTempo&&(!placed||placed.fit.verified<4||
    placed.fit.ratio<.90||placed.fit.rms>.06))continue;
  const begin=placed?.begin??(beatAnchor+
   Math.ceil((desired+nextPhase-beatAnchor)/period)*period-nextPhase);
  if(placed)beatAnchor=placed.oldBeat;
  const end=dur-.035,fade=end-begin;
  // This puts the actual attack INSIDE the measured outgoing window,
  // rather than extrapolating an inferred rhythm over the whole track.
  if(!Number.isFinite(begin)||begin<28||
     begin<win.start+.25||begin>win.end-1.10||
     begin>a.last-4.65||begin<a.last-11.9||
     fade<4.5||fade>11.8||
     (firstVoice-entry)/Math.max(1,ratio)<fade+.35)continue;
  const shape=Number(win.energyTrend);
  const phraseEvent=Array.isArray(a.structureEvents)?
   a.structureEvents.find(e=>Number.isFinite(e?.at)&&
    Math.abs(e.at-begin)<=1.25&&
    (e.direction==="rising"||e.direction==="falling"||
     e.direction==="harmonic")):null;
  // Rising or falling musical sections are better deliberate entrances
  // than arbitrary PCM windows. These are amplitude transitions, NEVER
  // labeled as chorus/drop/vocal absence without independent evidence.
  const structureBonus=phraseEvent?.direction==="rising"?.085:
   phraseEvent?.direction==="falling"?.05:
   phraseEvent?.direction==="harmonic"?.055:
   Number.isFinite(shape)&&Math.abs(shape)>=.40?.032:0;
  const measuredGrid=placed?.fit??measuredPulseAlignment(
   win.measuredBeatTimes,b.introBeatTimes,begin,entry,ratio);
  // A poor harmonic/groove match must NOT use the usual louder preview.
  // Only independently located, one-to-one PCM attacks can unlock the
  // exceptional low-band path, and even those remain non-certified.
  const independentLowBand=Boolean(!normallyCompatible&&
   cadence.scale===1&&placed?.fit?.verified>=4&&
   placed.fit.total>=4&&placed.fit.ratio>=.90&&
   placed.fit.rms<=.055&&Number(b.introBassRatio)>=.20);
  const lowBandOnsets=independentLowBand?
   measuredLowBandOnsetAgreement(win.onset,b.introOnset,
    begin-win.start,entry-(Number(b.safeIntroAt)||0),ratio):null;
  if(!normallyCompatible&&!lowBandOnsets)continue;
  // Independent pulse agreement is a ranking bonus and can veto a
  // badly aligned overlay only when BOTH decoders have reliable
  // timestamps from the same real-file analysis.
  // Even an imperfect local grid may CONTRADICT the proposed overlap.
  // Three or more measured pulses with <30% alignment veto the preview:
  // otherwise a drifting real rhythm can masquerade as matched bass.
  if(measuredGrid&&measuredGrid.total>=3&&
     measuredGrid.ratio<.30)continue;
  const quality=Math.min(1,pulse?.score??windowPeriod)*.25+
   Math.min(1,incoming?.score??introPeriod)*.24+
   g.score*.21+notes.focused*.13+notes.phrase*.07+
   structureBonus+
   (measuredGrid?Math.min(.12,measuredGrid.ratio*.12):0)+
   Math.min(.055,Math.max(0,a.last-begin-5)*.011)-
   (cadence.scale!==1?.045:0);
  if(!best||quality>best.quality)best={quality,begin,end,fade,
   independentLowBand:!!lowBandOnsets,
   independentOnsetScore:lowBandOnsets?.score??null,
   independentOnsetLagMs:lowBandOnsets?.lagMs??null,
   measuredWindowStart:win.start,
   beatAnchor,nextBeat:placed?.nextBeat??nextPhase,
   measuredBeatPlacement:!!placed,
   measuredPlacementError:placed?.fit.rms??null,
   grooveScore:g.score,
   structuralShift:phraseEvent?.direction||null,
   structuralMatch:!!phraseEvent,structureScore:structureBonus,
   beatPulseAgreement:measuredGrid?.ratio??null,
   strongBassBridge:!!(placed?.fit?.ratio>=.85&&
    placed.fit.rms<=.055&&cadence.scale===1&&
    g.score>=.69&&notes.focused>=.55&&
    Number(b.introBassRatio)>=.23)};
 }
 if(!best)return null;
 return {kind:"underlay",subduedRhythmicUnderlay:true,
  measuredWindowUnderlay:true,drumOnlyUnderlay:true,preserveTail:true,
  independentLowBand:best.independentLowBand,
  independentOnsetScore:best.independentOnsetScore,
  independentOnsetLagMs:best.independentOnsetLagMs,
  measuredWindowStart:best.measuredWindowStart,
  structuralMatch:best.structuralMatch,
  structuralShift:best.structuralShift,structureScore:best.structureScore,
  beatPulseAgreement:best.beatPulseAgreement,
  measuredBeatPlacement:best.measuredBeatPlacement,
  measuredPlacementError:best.measuredPlacementError,
  tempoScale:cadence.scale,
  begin:best.begin,end:best.end,fade:best.fade,entry,
  tempo:clamp(ratio,.965,1.035),gain:1,
  underlayVolume:best.independentLowBand?
   adaptiveUnderlayLevel(b,.06,.09):best.strongBassBridge?
   adaptiveUnderlayLevel(b,.16,.215):
   adaptiveUnderlayLevel(b,.105,.145),
  beatPeriod:period,beatAnchor:best.beatAnchor,nextBeat:best.nextBeat,
  score:Math.round(best.quality*100),grooveScore:best.grooveScore,
  quietCertified:false,safeOutroAt:null,
  silenceTrim:false,softTailTrim:false,trailing:0};
}
// Lower-tier continuity only after every stronger musical cue fails.
// Incoming audio is filtered to low frequencies at <10% gain until the
// outgoing song finishes naturally; no beatmatch or vocal absence claimed.
// RMS-normalized low-band preview: the track's measured intro relative
// level sets a restrained gain, never a boost above the configured cap.
function adaptiveUnderlayLevel(info,minimum,maximum){
 const relative=Number(info?.introDrive);
 const bass=info?.introBassRatio==null?null:Number(info.introBassRatio);
 if(!Number.isFinite(relative)||relative<=0)return minimum;
 const energy=clamp(1/Math.sqrt(Math.max(.20,relative)),.75,1.30);
 const bassFocus=Number.isFinite(bass)?clamp(bass/.30,.75,1.17):1;
 return clamp(minimum*energy*bassFocus,minimum*.75,maximum);
}
function adaptiveLowBandContinuity(a,b,dur){
 if(!a||!b||a.durationMismatch||b.durationMismatch||
    !Number.isFinite(dur)||dur<30||!Number.isFinite(a.duration)||
    Math.abs(a.duration-dur)>1.5||!Number.isFinite(a.last)||
    a.last<27||dur-a.last<-.2||dur-a.last>3.0||
    !hasImmediateMusicalIntro(b)||Number(b.introDrive)<.49||
    !Array.isArray(b.introOnset)||b.introOnset.length!==96||
    !Number.isFinite(b.bpm)||Number(b.beatConfidence)<.17)
    return null;
 const measuredBass=b.introBassRatio==null?null:Number(b.introBassRatio);
 const hasBass=Number.isFinite(measuredBass);
 const periodic=onsetPeriodicity(b.introOnset,b.bpm);
 // No guessed bass: an unindexed source requires strong repeated PCM
 // intro transients. No vocal detection is NEVER proof of no singing.
 if(hasBass?measuredBass<.15:
    !Number.isFinite(periodic)||periodic<.30)return null;
 const entry=musicalIntroEntry(b),end=dur-.035,
  begin=Math.min(a.last-2.7,end-3.35),fade=end-begin;
 if(!Number.isFinite(begin)||begin<26||fade<3.15||fade>6.8||
    begin>=a.last-2.4)return null;
 const firstVoice=Math.min(
  Number.isFinite(b.firstVoiceAt)?b.firstVoiceAt:Infinity,
  Number.isFinite(b.firstLyricAt)?b.firstLyricAt:Infinity);
 if(firstVoice-entry<fade+.35)return null;
 return {kind:"underlay",neutralAmbientUnderlay:true,
   subduedRhythmicUnderlay:true,drumOnlyUnderlay:true,preserveTail:true,
   begin,end,fade,entry,tempo:1,gain:1,
   underlayVolume:adaptiveUnderlayLevel(b,hasBass?.08:.055,.09),
   beatPeriod:null,beatAnchor:null,nextBeat:null,
   score:null,grooveScore:null,quietCertified:false,safeOutroAt:null,
   silenceTrim:false,softTailTrim:false,trailing:0};
}
function subduedRhythmicIntro(a,b,dur){
 if(!a||!b||a.durationMismatch||b.durationMismatch||
    !Number.isFinite(a.duration)||Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.last)||a.last<28||dur-a.last>10||dur-a.last<-.2||
    !Number.isFinite(a.bpm)||!Number.isFinite(b.bpm)||
    a.beatConfidence<.17||b.beatConfidence<.17||
    !Array.isArray(a.outroOnset)||a.outroOnset.length!==96||
    !Array.isArray(b.introOnset)||b.introOnset.length!==96||
    !hasImmediateMusicalIntro(b)||b.introDrive<.40)return null;
 const ratio=a.bpm/b.bpm;
 if(ratio<.975||ratio>1.025||
    onsetPeriodicity(a.outroOnset,a.bpm)<.12||
    onsetPeriodicity(b.introOnset,b.bpm)<.12)return null;
 const g=grooveAgreement(a,b),n=similarNotes(a,b),key=camelotMatch(a,b);
 const melodic=Number.isFinite(n.focused)&&Number.isFinite(n.phrase)&&
  n.focused>=.64&&n.phrase>=.50;
 const drumOnly=Boolean(!melodic&&Number.isFinite(n.focused)&&
  Number.isFinite(n.phrase)&&n.focused>=.43&&n.phrase>=.29&&
  g?.score>=.66&&g.correlation>=.33&&
  (key.weight<.14||key.score>=.48));
 if(!g||g.score<.65||g.correlation<.30||
    (!melodic&&!drumOnly)||
    (a.protectedEnding===true&&!drumOnly&&n.focused<.72)||
    (key.weight>=.10&&key.score<.42)||
    (!drumOnly&&Number(n.alignment?.score)>0&&
      Number(n.alignment?.weakest)<.42))
  return null;
 const entry=musicalIntroEntry(b);
 if((Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt-entry<2.6)||
    (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt-entry<2.6))return null;
 const period=60/a.bpm,
   beatAnchor=a.last-4+onsetGridPhase(a.outroOnset,a.bpm),
   nextBeat=(Number.isFinite(b.safeIntroAt)?b.safeIntroAt:0)+
      onsetGridPhase(b.introOnset,b.bpm)-entry;
 if(!Number.isFinite(nextBeat)||nextBeat<-.20||nextBeat>period+1.1)
  return null;
 // Anchor a subdued, non-vocal-cutting intro several actual kicks
 // before the last audible beat. Previously the -1.15s target often
 // admitted an almost-EOF fade indistinguishable from a normal skip.
 // The indexed onset evidence spans only four seconds: do not extrapolate
 // beyond its measured window or treat this as certified full beatmix.
 const ideal=Math.min(dur-3.5,a.last-3.1),
   begin=beatAnchor+Math.round((ideal+nextBeat-beatAnchor)/period)*period-nextBeat,
   end=dur-.035,fade=end-begin;
 if(!Number.isFinite(begin)||begin<28||begin<a.last-4.15||
    begin>a.last-2.20||fade<2.25||fade>11.8)return null;
 return {kind:"underlay",subduedRhythmicUnderlay:true,preserveTail:true,
   drumOnlyUnderlay:drumOnly,
   begin,end,fade,entry,tempo:Math.max(.975,Math.min(1.025,ratio)),
   gain:1,underlayVolume:drumOnly?.12:Math.max(.20,Math.min(.35,
    .20+(g.score-.65)*.6+(n.focused-.64)*.3)),
   beatPeriod:period,beatAnchor,nextBeat,
   score:Math.round((g.score*.42+n.focused*.36+n.phrase*.22)*100),
   grooveScore:g.score,quietCertified:false,safeOutroAt:null,
   silenceTrim:false,softTailTrim:false,trailing:0};
}
// On a genuinely measured musical release, bring in a compatible
// introduction WHILE the old quiet notes are still decaying, not after
// its last audible frame. This is NOT a beatmatch: neither a reliable
// downbeat nor a full vocal stem is guaranteed. The outgoing recording
// stays at full gain through its native end; incoming preview stays
// subdued until the old measured musical end, then becomes dominant in
// the low-energy tail. No seek, early pause, or unverified tail cut.
function desktopMeasuredReleaseLeadIn(a,b,dur){
 const r=a?.dropRelease;
 if(isIOS||!a||!b||a.durationMismatch||b.durationMismatch||
    a.protectedEnding===true||a.confidentTail===true||
    !Number.isFinite(dur)||!Number.isFinite(a.duration)||
    Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.last)||!Number.isFinite(a.safeOutroAt)||
    !Number.isFinite(r?.lastImpactAt)||!Number.isFinite(r?.releaseAt)||
    !Number.isFinite(r?.score)||!Number.isFinite(r?.quietLevel)||
    Math.abs(a.safeOutroAt-r.releaseAt)>.80||
    r.releaseAt<r.lastImpactAt||r.score<.72||r.quietLevel>.28||
    a.last-r.releaseAt<1.5||a.last-r.releaseAt>5.5||
    dur-a.last<1.65||dur-a.last>12||
    a.beatConfidence<.16||b.beatConfidence<.16||
    !Number.isFinite(a.bpm)||!Number.isFinite(b.bpm)||
    !hasImmediateMusicalIntro(b)||Number(b.introDrive)<.40||
    (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>r.releaseAt-4)||
    (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>r.releaseAt-3)||
    (Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<2)||
    (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<2))return null;
 const ratio=a.bpm/b.bpm;
 if(ratio<.955||ratio>1.045)return null;
 const groove=grooveAgreement(a,b),notes=similarNotes(a,b);
 const key=camelotMatch(a,b);
 if(!groove||groove.score<.63||groove.correlation<.26||
    !Number.isFinite(notes.focused)||notes.focused<.67||
    !Number.isFinite(notes.phrase)||notes.phrase<.50||
    (key.weight>=.14&&key.score<.54)||
    (Number(notes.alignment?.score)>0&&
     Number(notes.alignment.score)<.56))return null;
 const begin=r.releaseAt+.14,end=dur-.035,fade=end-begin;
 if(begin<26||begin>=a.last-1||fade<3||fade>12.5)return null;
 return {kind:"soft",measuredReleaseLeadIn:true,
   begin,end,fade,entry:musicalIntroEntry(b),tempo:1,gain:1,
   releaseLastMusicalAt:a.last,
   score:Math.round((groove.score*.30+notes.focused*.40+
     notes.phrase*.30)*100),grooveScore:groove.score,
   quietCertified:false,preserveTail:true,
   safeOutroAt:null,silenceTrim:false,softTailTrim:false,trailing:0};
}
// Cross-tempo continuity for a genuinely MEASURED final musical decay.
// A mismatched BPM is not permission to layer two full drum sections, but
// a quiet, still audible final release can host the next recognisable intro.
// The original track stays at full gain until its native end; the incoming
// preview remains subdued while its last measured musical notes ring, then
// reaches normal volume in the genuine post-musical tail. This is NEVER a
// certified beatmatch or a digital-silence trim.
function measuredMusicalTailUnderlay(a,b,dur){
 const r=a?.dropRelease;
 if(isIOS||!a||!b||a.durationMismatch||b.durationMismatch||
    a.protectedEnding===true||a.confidentTail===true||
    !Number.isFinite(dur)||!Number.isFinite(a.duration)||
    Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.last)||!Number.isFinite(r?.lastImpactAt)||
    !Number.isFinite(r?.releaseAt)||!Number.isFinite(r?.score)||
    !Number.isFinite(r?.quietLevel)||r.score<.70||r.quietLevel>.30||
    r.releaseAt<r.lastImpactAt||
    a.last-r.releaseAt<1.5||a.last-r.releaseAt>5.5||
    a.last-r.lastImpactAt<1.8||a.last-r.lastImpactAt>6||
    dur-a.last<2.5||dur-a.last>12||
    !Number.isFinite(b.introDrive)||b.introDrive<.20||
    !Number.isFinite(b.first)||b.first>1.05||
    Number(b.beatConfidence)<.16||
    !Array.isArray(b.introOnset)||b.introOnset.length!==96||
    !Number.isFinite(b.bpm)||
    onsetPeriodicity(b.introOnset,b.bpm)<.20)return null;
 // No silent LRC or missing speech detection can certify vocal absence.
 // The final sung phrase must have ended before the measured last impact.
 const lyricSafe=Number.isFinite(a.lastLyricAt)&&
   a.lastLyricAt<=r.lastImpactAt-3.3;
 const voiceSafe=Boolean(a.voiceModel&&
   Number.isFinite(a.voiceScannedEnd)&&a.voiceScannedEnd>=a.last-.65&&
   Number.isFinite(a.lastVoiceAt)&&
   a.lastVoiceAt<=r.lastImpactAt-2.3);
 if(!lyricSafe&&!voiceSafe)return null;
 if((Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>r.lastImpactAt-2.3)||
    (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>r.lastImpactAt-3.3))
   return null;
 // The incoming first words must not be thrown away in a muted preview.
 // Guarded LRC is deliberately early by up to 2.8 s; even that
 // conservative onset must land only as the original notes are fading.
 const firstVoice=Math.min(
   Number.isFinite(b.firstVoiceAt)?b.firstVoiceAt:Infinity,
   Number.isFinite(b.firstLyricAt)?b.firstLyricAt:Infinity);
 if(!Number.isFinite(firstVoice)||firstVoice<1.45)return null;
 const begin=Math.max(r.lastImpactAt-.10,a.last-3.8);
 const end=dur-.035,fade=end-begin;
 if(begin<28||begin>a.last-1.4||
    firstVoice<a.last-begin-1.05||
    fade<4.5||fade>11.8)return null;
 return {kind:"underlay",measuredReleaseHandoff:true,
  preserveTail:true,drumOnlyUnderlay:false,
  begin,end,fade,entry:musicalIntroEntry(b),
  tempo:1,gain:1,quietCertified:false,
  releaseLastMusicalAt:a.last,
  underlayVolume:adaptiveUnderlayLevel(b,.105,.18),
  score:null,grooveScore:null,
  beatPeriod:null,beatAnchor:null,nextBeat:null,
  safeOutroAt:null,silenceTrim:false,softTailTrim:false,trailing:0};
}
// Low-energy postlude lead-in: the outgoing song stays at full gain
// through its natural ending. No claim of a BPM/key/beat match is made.
function lowEnergyPostludeLeadIn(a,b,dur){
 // A weak final release is NOT enough to prove a safe musical exit.
 // For verified PCM releases require lyric timing or a completed voice scan.
 const release=a?.dropRelease;
 const safeRelease=Boolean(release&&
    Number(release.score)>=.70&&Number(release.quietLevel)<=.30&&
    Number.isFinite(release.lastImpactAt)&&
    Number.isFinite(release.releaseAt)&&
    release.releaseAt>=release.lastImpactAt&&
    Number.isFinite(a.last)&&a.last-release.releaseAt>=1.65&&
    a.last-release.releaseAt<=5.5&&
    (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt<a.last-6||
     a.voiceModel&&Number.isFinite(a.voiceScannedEnd)&&
     a.voiceScannedEnd>=a.last-1&&
     (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<a.last-5)));
 if(!a||!b||a.durationMismatch||b.durationMismatch||
    a.protectedEnding===true||a.confidentTail===true||
    (release&&!safeRelease)||
    (Number.isFinite(a.safeOutroAt)&&!safeRelease)||
    !Number.isFinite(dur)||
    !Number.isFinite(a.duration)||Math.abs(a.duration-dur)>1.5||
    !Number.isFinite(a.last)||a.last<26||
    !hasImmediateMusicalIntro(b)||b.introDrive<.20)return null;
 const gap=dur-a.last;
 if(gap<2.6||gap>11.8||
    (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>a.last-5.2)||
    (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>a.last-1.2)||
    (Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<1)||
    (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<1))return null;
 const begin=a.last+Math.min(.45,Math.max(.28,gap*.075));
 const end=dur-.035,fade=end-begin;
 if(fade<1.8||fade>11.4)return null;
 return {kind:"postlude",postMusicalTailUnderlay:true,preserveTail:true,
  begin,end,fade,entry:musicalIntroEntry(b),tempo:1,gain:1,
  quietCertified:false,safeOutroAt:null,softTailTrim:false,
  silenceTrim:false,trailing:0,score:null};
}
// One owner for the actual playback plan, inspection and listening audits.
function playbackTransition(a,b,dur){
   const stored=a?.structuralBeatPlans?.[b?.sha]||a?.pcmBeatPlans?.[b?.sha];
   const checked=[stored?.cue,...(stored?.cues||[])].filter(p=>{
    const c=p?.composite,e=c?.introductionExposure;
    return c?.sourceSha===a?.sha&&c?.targetSha===b?.sha&&
     e?.sourceSha===a?.sha&&e?.targetSha===b?.sha&&e?.assetSha256===c?.sha256&&
     e?.method==='rendered-introduction-band-masking-screen-v2';
   });
   // Do not replace a measured masked intro with an unverified quiet preview
   // of the same opening. A positively checked alternative remains eligible.
   if(checked.some(p=>p.composite.introductionExposure.accepted===false)&&
      !checked.some(p=>p.composite.introductionExposure.accepted===true))return null;
   let candidate=transition(a,b,dur);
   // A late start is intentional for an independently quiet, intact tail.
   // Do not replace its unity-gain native entrance with a subdued preview
   // merely because it begins after the last audible source sample.
   if(candidate?.nativeCleanTail&&validateNativeCleanTailCue(a?.structuralBeatPlans?.[b?.sha],candidate,a,b,dur))return candidate;
   if(!candidate||candidate.kind==="cut"||
      (Number.isFinite(candidate.begin)&&
       Number.isFinite(a?.last)&&
       candidate.begin>a.last+.20)){
    // Never replace a verified beat / musical release with this tier.
    // Only offer a quiet, low-band preview where otherwise the player
    // would switch directly or wait for an already-silent tail.
    const gentle=adaptiveLowBandContinuity(a,b,
      dur);
    if(gentle)candidate=gentle;
   }
   let compatibleCandidate=!!candidate&&
     musicallyCompatibleOverlay(a,b,candidate);
   if(candidate&&!compatibleCandidate){
    const alternate=certifiedAlternateRelease(a,b,
      dur,candidate);
    if(alternate!==candidate){candidate=alternate;compatibleCandidate=true}
   }
   const weakIphoneMatch=isIOS&&candidate&&
     (!compatibleCandidate||
      !iphoneBeatPairCertified(a,b,candidate)||
      !iphoneQuietReleaseCertified(a,candidate));
   const weakDesktopMatch=!isIOS&&candidate&&
     (!compatibleCandidate||
      !desktopBeatPairCertified(a,b,candidate)||
      // Desktop measured release has an independent audio/voice certificate.
      // Safari's quiet-release check cannot veto this other safe cue.
      (candidate.measuredReleaseLeadIn!==true&&
       !iphoneQuietReleaseCertified(a,candidate)));
   // An ordinary late soft cue can conceal an EARLIER, independently
   // certified musical decay. Compare both instead of automatically
   // waiting until the outgoing song has already become silent.
   const latePlannedSoft=Boolean(candidate&&
      ["soft","fade","rise","continuity"].includes(candidate.kind)&&
      Number.isFinite(candidate.begin)&&
      Number.isFinite(a?.dropRelease?.releaseAt)&&
      candidate.begin>a.dropRelease.releaseAt+1.2);
   const proposedQuiet=(weakIphoneMatch||weakDesktopMatch||!candidate||
      latePlannedSoft)&&a&&b?
       certifiedNeutralBridge(a,b,dur):null;
   const certifiedQuietAlternative=proposedQuiet&&
     musicallyCompatibleOverlay(a,b,proposedQuiet)?
       proposedQuiet:null;
   // Different-BPM introductions may enter only after a verified,
   // lyric-safe quiet release. Never label this a beatmatch.
   const tempoFree=a&&b&&!isIOS&&
     typeof tempoFreeReleaseBridge==="function"?
     tempoFreeReleaseBridge(a,b,dur):null;
   const certifiedTempoFree=tempoFree&&
     musicallyCompatibleOverlay(a,b,tempoFree)?
      tempoFree:null;
   const finalImpact=a&&b&&!isIOS?
      desktopFinalImpactRelay(a,b,dur):null;
   const certifiedImpact=finalImpact&&
      musicallyCompatibleOverlay(a,b,finalImpact)?
       finalImpact:null;
   const postlude=a&&b&&!isIOS?
      desktopMeasuredPostludeBridge(a,b,dur):null;
   const certifiedPostlude=postlude&&
     musicallyCompatibleOverlay(a,b,postlude)?
      postlude:null;
   const proposedContinuity=a&&b?
      continuityFallback(a,b,dur):null;
   const compatibleContinuity=proposedContinuity&&
      musicallyCompatibleOverlay(a,b,proposedContinuity)?
       proposedContinuity:null;
   // Prioritize an acoustically finished song over an abrupt hard cut.
   const silentBridge=!isIOS&&a&&b?
     desktopSilentTailBridge(a,b,dur):null;
   const mobileSilentBridge=isIOS&&a&&b?
     iphoneSilentTailBridge(a,b,dur):null;
   const possibleSilentBridge=silentBridge||mobileSilentBridge;
   const certifiedSilentBridge=possibleSilentBridge&&
     musicallyCompatibleOverlay(a,b,possibleSilentBridge)?
      possibleSilentBridge:null;
   let chosen=compatibleCandidate?candidate:null;
   if(latePlannedSoft&&certifiedQuietAlternative&&
      certifiedQuietAlternative.begin+.65<candidate.begin)
    chosen=certifiedQuietAlternative;
   const realBeat=chosen&&["beat","snap","phrase"].includes(chosen.kind)?chosen:null;
   return (weakIphoneMatch||weakDesktopMatch)?
      certifiedImpact||certifiedQuietAlternative||certifiedSilentBridge||certifiedPostlude||certifiedTempoFree:
     realBeat||certifiedImpact||(chosen&&chosen.kind!=="cut"?chosen:null)||
      certifiedQuietAlternative||certifiedSilentBridge||certifiedPostlude||certifiedTempoFree||
      compatibleContinuity||chosen;
}
function transition(a,b,actualDuration){
 const cue=synchronizeBeatCue(a,b,unalignedTransition(a,b,actualDuration));
 return cue&&!incomingContentDecision(b,cue).allowed?null:cue;
}
// This fallback is invoked ONLY after the first cue failed independent
// playback certification. All genuine beat joins keep their priority.
function certifiedAlternateRelease(a,b,dur,failed){
 if(!failed||failed.kind==="cut"||!a||!b)return failed;
 b={...b,safeIntroAt:musicalIntroEntry(b)};
 if(!isIOS){
  const release=desktopMeasuredReleaseLeadIn(a,b,Number(dur));
  if(release&&musicallyCompatibleOverlay(a,b,release))return release;
 }
 const post=lowEnergyPostludeLeadIn(a,b,Number(dur));
 if(post&&musicallyCompatibleOverlay(a,b,post))return post;
 return failed;
}
function unalignedTransition(a,b,actualDuration){
 const dur=Number(actualDuration);
 const structural=indexedStructuralBeatBridge(a,b,dur);
 if(structural)return structural;
 if(!Number.isFinite(dur)||dur<26||!a||!b||
    a.durationMismatch||b.durationMismatch||!Number.isFinite(a.duration)||
    Math.abs(a.duration-dur)>1.5||!hasImmediateMusicalIntro(b))return null;
 const openingEntry=musicalIntroEntry(b);
 if(openingEntry!==(Number.isFinite(b.safeIntroAt)?clamp(b.safeIntroAt,0,18):0))
  b={...b,safeIntroAt:openingEntry};
 const fullBeat=measuredFullBeatBridge(a,b,dur);
 if(fullBeat)return fullBeat;
 const early=earlyMatchedBar(a,b,dur);
 if(early)return early;
 const releaseBeat=rhythmicReleaseBeatBridge(a,b,dur);
 if(releaseBeat)return releaseBeat;
 const rhythmic=verifiedRhythmicGridBridge(a,b,dur);
 if(rhythmic)return rhythmic;
 const activeBeat=strongInstrumentalBeatBridge(a,b,dur);
 if(activeBeat)return activeBeat;
 const measured=measuredBeatBridge(a,b,dur);
 if(measured)return measured;
 const scannedSnap=verifiedInstrumentalSnap(a,b,dur);
 if(scannedSnap)return scannedSnap;
 const pulse=measuredPulseUnderlay(a,b,dur);
 if(pulse)return pulse;
 const extendedRhythm=measuredWindowRhythmUnderlay(a,b,dur);
 if(extendedRhythm)return extendedRhythm;
 const softEntry=subduedRhythmicIntro(a,b,dur);
 if(softEntry)return softEntry;
 // A trusted low-energy *musical* release is preferable to waiting
 // until the old audio has already finished.
 const earlyRelease=typeof desktopMeasuredReleaseLeadIn==="function"?
   desktopMeasuredReleaseLeadIn(a,b,dur):null;
 if(earlyRelease)return earlyRelease;
 const measuredTail=measuredMusicalTailUnderlay(a,b,dur);
 if(measuredTail)return measuredTail;
 const postlude=lowEnergyPostludeLeadIn(a,b,dur);
 if(postlude)return postlude;
 // First try a MUSICAL phrase bridge: last significant drop/beat is
 // protected, the remaining release is genuinely quiet, and the next
 // track starts with music rather than another quiet passage.
 // It is better to leave a track intact than manufacture a bad transition.
 const release=a.dropRelease;
 // The last karaoke timestamp is the *start* of a lyric line, not the
 // end of the singer's voice. An absolute "12 seconds from last lyric"
 // veto used to reject a genuine settled fade (recording 2026-11-02).
 // After the final measured beat has clearly decayed, allow only a short,
 // neutral overlap. Never seek over the old ending or mix across a new
 // late vocal detection.
 const decayEnd=clamp(Number(a.last)+.07,13,dur-.025);
 const decayVerified=release&&a.protectedEnding!==true&&
   Number.isFinite(release.releaseAt)&&
   release.releaseAt<=decayEnd-3.4&&
   Number.isFinite(release.quietLevel)&&release.quietLevel<=.20&&
   release.score>=.76;
 const vocalLate=Number.isFinite(a.lastLyricAt)&&
   a.lastLyricAt>=decayEnd-12;
 if(decayVerified&&vocalLate&&
    a.lastLyricAt<=release.releaseAt+.5&&
    (!Number.isFinite(a.lastVoiceAt)||
      a.lastVoiceAt<=release.releaseAt+.6)&&
    (b.introDrive===undefined||b.introDrive>=.33)){
  // Four seconds after the last LRC onset leaves room for the whole
  // sung phrase; a model-detected voice end needs its own 1.8s margin.
  const begin=Math.max(release.releaseAt+1.5,
    a.lastLyricAt+4,
    Number.isFinite(a.lastVoiceAt)?a.lastVoiceAt+1.8:0,
    decayEnd-5.5);
  const fade=decayEnd-begin;
  if(fade>=2.5&&fade<=5.5){
   const trim=Boolean(a.confidentTail&&a.last<dur-1.65);
   return {entry:Number.isFinite(b.safeIntroAt)?clamp(b.safeIntroAt,0,18):0,
    begin,end:decayEnd,fade,kind:"soft",tempo:1,gain:1,
    silenceTrim:trim,softTailTrim:false,
    trailing:trim?Math.max(0,dur-a.last):0,
    safeOutroAt:begin,quietCertified:true,
    neutralRelease:true,verifiedDecayAfterLyrics:true,
    decayReleaseAt:release.releaseAt,dropReleaseBridge:false,
    score:null};
  }
 }
 if(release&&release.releaseAt<a.last-2.1&&a.protectedEnding!==true&&
    b.introDrive>=.33&&a.beatConfidence>=.17&&b.beatConfidence>=.17){
  const lateSinging=(Number.isFinite(a.lastLyricAt)&&
      a.lastLyricAt>=release.releaseAt-3)||
    (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>=release.releaseAt-3);
  const nextVocal=(Number.isFinite(b.firstLyricAt)&&
     b.firstLyricAt<=2.6)||(Number.isFinite(b.firstVoiceAt)&&
     b.firstVoiceAt<=2.6);
  const notes=similarNotes(a,b),groove=grooveAgreement(a,b);
  const bpmA=Number(a.bpm),bpmB=Number(b.bpm);
  const ratios=[.5,1,2].map(scale=>bpmA/(bpmB*scale));
  const ratio=ratios.reduce((best,r)=>Math.abs(Math.log2(r))<
    Math.abs(Math.log2(best))?r:best,ratios[0]);
  const harmonyStrong=notes.matches&&Number(notes.focused)>=.74&&
    Number(notes.phrase)>=.55&&
    (!notes.alignment||notes.alignment.matches);
  // No "silence vs silence" match. Require a driven beginning and the
  // real final beat groove, not just an approximate global key.
  const compatible=ratio>=.95&&ratio<=1.05&&
    groove?.score>=.73&&harmonyStrong;
  // A decay measured on the genuine audio allows the next intro to enter
  // *during the musical release*, even without encoded digital silence.
  // Never truncate the outgoing song's last audible samples.
  const instrumentalTailProven=Number.isFinite(a.lastLyricAt)&&
    a.lastLyricAt<=release.releaseAt-3;
  const measuredQuiet=Number.isFinite(release.quietLevel)&&
    release.quietLevel<=.23&&release.score>=.67&&
    a.protectedEnding!==true;
  if(compatible&&!lateSinging&&!nextVocal&&
     (!isIOS||instrumentalTailProven||measuredQuiet)){
   const end=clamp(a.last+.07,13,dur-.025);
   const begin=Math.max(release.releaseAt,
     release.lastImpactAt+1.05,end-5.7);
   const fade=end-begin;
   if(fade>=2.35&&fade<=6.3){
    const entry=Number.isFinite(b.safeIntroAt)?clamp(b.safeIntroAt,0,18):0;
    const kind=fade<3.5?"soft":"beat";
    const trim=Boolean(a.confidentTail&&a.last<dur-1.65);
    return {entry,begin,end,fade,kind,
      tempo:kind==="beat"?clamp(ratio,.97,1.03):1,
      gain:a.level&&b.level?clamp(a.level/b.level,.87,1.13):1,
      score:Math.round((notes.score??.8)*100),grooveScore:groove.score,
      silenceTrim:trim,softTailTrim:false,
      quietCertified:instrumentalTailProven||measuredQuiet,safeOutroAt:begin,
      trailing:trim?Math.max(0,dur-a.last):0,dropReleaseBridge:true,
      beatPeriod:kind==="beat"?60/bpmA:null,beatAnchor:release.lastImpactAt,
      nextBeat:Number.isFinite(b.introBeat)?b.introBeat-entry:null};
   }
  }
 }
 // A long quiet break with a brief LOUD return is a different case.
 // Do not mistake the returning music for safe silence. Only an ending
 // already verified as instrumental (timed last lyric or a full vocal
 // scan with no late vocal detection) may be abbreviated.
 const lateBreak=a.outroBreak;
 if(lateBreak&&lateBreak.end<dur-1){
  const lyricSafe=Number.isFinite(a.lastLyricAt)&&
   a.lastLyricAt<=lateBreak.start-4.5;
  const lateVoice=Number.isFinite(a.lastVoiceAt)&&
   a.lastVoiceAt>=lateBreak.start-4.5;
  // A missed voice event is never proof of an instrumental outro.
  const gapVoiceFree=false;
  const harmony=similarNotes(a,b),rhythm=grooveAgreement(a,b);
  const bpmA=Number(a.bpm),bpmB=Number(b.bpm);
  const speed=bpmA>0&&bpmB>0?
   [.5,1,2].map(scale=>bpmA/(bpmB*scale))
   .reduce((best,r)=>Math.abs(Math.log2(r))<Math.abs(Math.log2(best))?r:best):1;
  // A matched beat and a matched chord boundary are required. These
  // conditions distinguish a useful DJ handoff from merely skipping audio.
  if((lyricSafe||gapVoiceFree)&&!lateVoice&&(b.introDrive===undefined||b.introDrive>=.32)&&
     harmony.matches&&harmony.focused>=.77&&rhythm?.score>=.79&&
     a.beatConfidence>=.2&&b.beatConfidence>=.2&&
     speed>=.96&&speed<=1.04){
   const start=lateBreak.start,end=lateBreak.end;
   const begin=lateBreak.fadeStart,entry=
    Number.isFinite(b.safeIntroAt)?clamp(b.safeIntroAt,0,18):0;
   return {entry,begin,end,fade:end-begin,
    kind:style==="auto"?"beat":style,
    tempo:clamp(speed,.97,1.03),
    gain:a.level&&b.level?clamp(a.level/b.level,.87,1.13):1,
    score:Math.round((harmony.score??.8)*100),
    grooveScore:rhythm.score,
    silenceTrim:true,softTailTrim:true,
    quietCertified:true,safeOutroAt:begin,trailing:dur-end,
    lateInstrumentalBreak:true,outroGapStart:start,
    beatPeriod:60/bpmA,beatAnchor:lateBreak.beatAnchor,
    nextBeat:Number.isFinite(b.introBeat)?b.introBeat-entry:null};
  }
 }
 // If the final passage contains a long quiet valley followed only by
 // very subdued audio, hand off near the START of the valley, not at
 // the end of the encoded MP3. This path requires BPM AND harmony.
 const gap=a.outroGap;
 if(gap&&gap.end<dur-1.5){
  const protectedVoice=Number.isFinite(a.lastVoiceAt)&&
    a.lastVoiceAt>=gap.start-3.5;
  const protectedLyrics=Number.isFinite(a.lastLyricAt)&&
    a.lastLyricAt>=gap.start-3.5;
  const beatDistance=bpmGap(a,b);
  const notes=similarNotes(a,b);
  const keys=camelotMatch(a,b);
  const matching=notes.matches||
    (notes.focused>=.78&&notes.phrase>=.68&&keys.score>=.90);
  if(!protectedVoice&&!protectedLyrics&&(b.introDrive===undefined||b.introDrive>=.32)&&matching&&beatDistance<=10&&
     a.beatConfidence>=.12&&b.beatConfidence>=.12){
   const bpmA=Number(a.bpm),bpmB=Number(b.bpm);
   const ratios=[.5,1,2].map(scale=>bpmA/(bpmB*scale));
   const ratio=ratios.reduce((best,r)=>
    Math.abs(Math.log2(r))<Math.abs(Math.log2(best))?r:best,ratios[0]);
   const beatMix=ratio>=.94&&ratio<=1.06;
   const end=clamp(gap.end,18,dur-1.0);
   const begin=clamp(gap.fadeStart,0,end-3);
   const entry=Number.isFinite(b.safeIntroAt)?clamp(b.safeIntroAt,0,18):0;
   return {entry,begin,end,fade:end-begin,
    kind:beatMix?"beat":"soft",
    tempo:beatMix?clamp(ratio,.97,1.03):1,
    gain:a.level&&b.level?clamp(a.level/b.level,.87,1.13):1,
    score:Math.round((notes.score??.8)*100),
    // The quiet interval begins *after* the musical release; keep
    // the preview audible while the old outro settles.
    silenceTrim:true,softTailTrim:true,quietCertified:true,
    safeOutroAt:begin,trailing:dur-end,
    beatPeriod:beatMix?60/bpmA:null,
    beatAnchor:beatMix?gap.beatAnchor:null,
    nextBeat:beatMix?(Number.isFinite(b.introBeat)?b.introBeat-entry:null):null,
    outroGapStart:gap.start};
  }
 }
 const digital=Boolean(a.confidentTail&&a.last<dur-1.65);
 const weak=a.softOutro;
 const protectedTail=weak&&(
  (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>=weak.start-2)||
  (Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>=weak.start-2));
 const soft=Boolean(!digital&&weak&&!protectedTail&&weak.end<dur-1.65);
 const trim=digital||soft;
 const musicalEnd=digital?Math.min(dur,a.last):soft?weak.end:dur;
 // Never jump ahead into a quiet, real introduction.
 const entry=Number.isFinite(b.safeIntroAt)?clamp(b.safeIntroAt,0,18):0;
 let end=clamp(musicalEnd+(trim?.07:-.04),13,dur-.025);
 let safe=Number.isFinite(a.safeOutroAt)?clamp(a.safeOutroAt,0,end):
  soft?clamp(weak.fadeStart,0,end):null;
 // Timed karaoke can reveal a full instrumental outro even when its
 // drums remain loud. Keep a generous 8-second margin after the last lyric.
 // If the last phrase is too near the end, don't overlap it at all.
 if(Number.isFinite(a.lastLyricAt)){
  if(end-a.lastLyricAt<12)safe=end;
  else if(end-a.lastLyricAt>=18){
   const lyricalExit=Math.max(a.lastLyricAt+8,end-8);
   safe=safe===null?lyricalExit:Math.max(safe,lyricalExit);
  }else if(safe!==null)safe=Math.max(safe,a.lastLyricAt+8);
  if(safe!==null)safe=Math.min(end,safe);
 }
 // Model detections are a safety veto. No detection is NOT evidence of no vocals.
 if(Number.isFinite(a.lastVoiceAt)){
  const voiceEnd=clamp(a.lastVoiceAt,0,end);
  if(end-voiceEnd<12)safe=end;
  else safe=safe===null?Math.max(voiceEnd+6,end-8):
   Math.max(safe,voiceEnd+6);
  safe=Math.min(end,safe);
 }
 const notes=similarNotes(a,b);
 // A transient alone does NOT prove that a final note, reverb tail or
 // syllable can be cut. Keep the entire audible ending. Blend only inside
 // a verified quiet tail; cut only verified digital silence (trim below).
 // lastNoteAt remains useful as harmonic onset metadata.
 const available=safe===null?0:end-safe;
 const common={entry,tempo:1,gain:1,score:null,silenceTrim:trim,
   trailing:trim?Math.max(0,dur-musicalEnd):0,safeOutroAt:safe,
   // Unlike desktop, the iPhone cannot reliably attenuate native playback.
   // Only overlay when the audio analysis itself found a settled quiet outro.
   quietCertified:Number.isFinite(safe)&&(Number.isFinite(a.safeOutroAt)||soft),
    softTailTrim:soft};
 // Reject silence-versus-silence even in the legacy crossfade paths.
 // The opening may be soft music: preserve it without an overlap.
 if(Number.isFinite(b.introDrive)&&b.introDrive<.30)
  return trim?{...common,begin:end,end,fade:0,kind:"cut"}:null;
 // Leave the actual song intact if we cannot prove there is a safe outro.
 // Verified silence can be skipped only AFTER the last audible part.
 if(available<1.75){
  // A protected full-tail bridge on desktop: play the next harmonic intro
  // quietly underneath the last chord without cutting the original early.
  // Never trigger if timed lyrics or the voice detector report late singing.
  const bpmA=Number(a.bpm)||120,bpmB=Number(b.bpm)||120;
  const tempoDelta=Math.min(...[.5,1,2].map(scale=>
   Math.abs(Math.log2(bpmA/(bpmB*scale)))));
  const vocalLate=(Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>end-5)||
   (Number.isFinite(a.lastLyricAt)&&a.lastLyricAt>end-6);
  const nextStartsVocal=(Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<3.5)||
   (Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<3.5);
  const groove=grooveAgreement(a,b);
  const harmonicProof=notes.matches&&notes.focused>=.80&&
    notes.phrase>=.68&&(!notes.alignment||notes.alignment.matches);
  const key=camelotMatch(a,b);
  const rhythmProof=(groove&&groove.score>=.70)||
    (notes.alignment?.matches&&notes.alignment.score>=.84);
  const canBridge=a.protectedEnding!==true&&
   (b.introDrive===undefined||b.introDrive>=.30)&&
   a.outroFinalNotes&&b.introAttackNotes&&
   a.beatConfidence>=.20&&b.beatConfidence>=.20&&
   harmonicProof&&rhythmProof&&(!key.weight||key.score>=.55)&&
   tempoDelta<=.07&&!vocalLate&&!nextStartsVocal;
  if(canBridge){
   const seconds=notes.alignment?.matches?
    clamp(notes.alignment.fade,3.65,5.2):
    clamp(8*60/bpmA,3.65,4.7);
   const tempoRatio=[.5,1,2].map(scale=>bpmA/(bpmB*scale))
    .reduce((best,r)=>Math.abs(Math.log2(r))<Math.abs(Math.log2(best))?r:best);
   // A timestamp is only the START of a lyric line. A real indexed
   // recording also needs proof of a long-enough vocal exit, followed by
   // the same beat/harmony certification used by the actual player.
   const entryAt=end-seconds;
   const verifiedInstrumentalEnd=Boolean(
    Number.isFinite(a.lastLyricAt)&&a.lastLyricAt<=entryAt-6.5||
    a.voiceModel&&Number.isFinite(a.voiceScannedEnd)&&
     a.voiceScannedEnd>=end-.75&&
     (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<=entryAt-4));
   const mobileSafe=Boolean(verifiedInstrumentalEnd&&groove?.score>=.80);
   if((a.precomputed!==true||verifiedInstrumentalEnd)&&
      (!isIOS||mobileSafe)){
    const proposal={...common,begin:entryAt,end,fade:seconds,
     kind:style==="auto"?"beat":style,
     tempo:clamp(tempoRatio,.97,1.03),
     quietCertified:mobileSafe,strongBeatBridge:true,
     safeOutroAt:entryAt,
     softTailTrim:false,score:Math.round(notes.score*100),
     grooveScore:groove?.score??null,
     beatPeriod:60/bpmA,beatAnchor:a.beatAnchor,
     nextBeat:Number.isFinite(b.introBeat)?b.introBeat-entry:null};
    // A real MP3 cannot claim to be beatmatched if the real player would
    // reject its beat window. Synthetic compatibility fixtures retain their
    // original intentionally unmeasured behavior.
    if(!(a.precomputed===true&&b.precomputed===true&&
       typeof desktopBeatPairCertified==="function"&&
       !desktopBeatPairCertified(a,b,proposal)))
     return proposal;
   }
  }
  const shortJoin=rhythmicFullTailJoin(a,b,dur);
  if(shortJoin)return shortJoin;
  return trim?{...common,begin:end,end,fade:0,kind:"cut"}:null;
 }
 const bpm=Number(a.bpm)||120;
 const ratios=b.bpm?[.5,1,2].map(mult=>bpm/(b.bpm*mult)):[1];
 const ratio=ratios.reduce((best,r)=>
  Math.abs(Math.log2(r))<Math.abs(Math.log2(best))?r:best,ratios[0]);
 const beatClose=a.beatConfidence>=.13&&b.beatConfidence>=.13&&
  ratio>=.94&&ratio<=1.06;
 const tailHarmony=a.outroChroma||a.chroma;
 const headHarmony=b.introChroma||b.chroma;
 const reliable=hasReliableHarmony(tailHarmony)&&hasReliableHarmony(headHarmony);
 const harmonic=reliable?compatibility({chroma:tailHarmony},{chroma:headHarmony}):null;
 const compatible=beatClose&&notes.matches&&harmonic!==null&&harmonic>=.75;
 // Similar BPM alone is not enough to overlap mismatched notes.
 if(!notes.matches){
  // An incompatible chord boundary should not create a long two-key mix.
  // But a *measured* decaying outro is already too quiet to warrant
  // waiting through the entire encoded MP3. Let the next song enter with
  // a short neutral fade after the final impact, never a fake beatmatch.
  // The outgoing song is still played through its last audible samples.
  const release=a.dropRelease;
  const measuredSettledRelease=Boolean(release&&
   Number.isFinite(release.quietLevel)&&release.quietLevel<=.23&&
   release.score>=.67&&a.protectedEnding!==true&&
   Number.isFinite(safe)&&safe>=release.releaseAt-.2&&
   (!Number.isFinite(a.lastVoiceAt)||a.lastVoiceAt<=safe-1.5)&&
   (!Number.isFinite(a.lastLyricAt)||a.lastLyricAt<=safe-1.5));
  const quiet=measuredSettledRelease||a.quietTail===true||soft;
  if(quiet&&(b.introDrive===undefined||b.introDrive>=.30)&&
     Number.isFinite(safe)&&available>=2.6){
   const duration=Math.min(measuredSettledRelease?5.0:2.6,available-.12);
   return {...common,begin:end-duration,end,fade:duration,kind:"soft",
    quietCertified:common.quietCertified||measuredSettledRelease,
    neutralRelease:measuredSettledRelease};
  }
  return trim?{...common,begin:end,end,fade:0,kind:"cut"}:null;
 }
 const earlyNextVoice=(Number.isFinite(b.firstLyricAt)&&b.firstLyricAt<8)||
  (Number.isFinite(b.firstVoiceAt)&&b.firstVoiceAt<8);
 const longMix=compatible&&(b.introDrive===undefined||b.introDrive>=.30)&&available>=4.4&&!earlyNextVoice;
 // Incompatible tracks: at most a discreet fade in a confirmed quiet tail.
 const kind=style==="auto"?(longMix?"beat":"soft"):style;
 const requestedBase=kind==="beat"?
  clamp(4*4*60/bpm,4.5,8):style==="auto"?2.8:mixSeconds;
 // Limit the fade to the region whose harmony was checked.
 const requested=notes.alignment?.matches?
  Math.min(requestedBase,notes.alignment.fade+.35):requestedBase;
 const fade=clamp(Math.min(requested,available-.08),1.5,Math.min(10,end-8));
 if(fade<1.6)return trim?{...common,begin:end,end,fade:0,kind:"cut"}:null;
 let begin=end-fade;
 if(kind==="beat"&&a.beatAnchor&&a.beatConfidence>=.13){
  const period=60/bpm;
  begin+=clamp(a.beatAnchor+Math.round((begin-a.beatAnchor)/period)*period-begin,-.20,.20);
 }
 begin=clamp(begin,safe,end-1.5);
 const effectiveFade=end-begin;
 const finalKind=kind==="beat"&&effectiveFade<3.5?"soft":kind;
 const tempo=beatClose&&finalKind==="beat"?clamp(ratio,.97,1.03):1;
 const gain=a.level&&b.level?clamp(a.level/b.level,.87,1.13):1;
 // Beat phase and tempo are distinct: align using a tiny playback delay
 // rather than seeking forward and losing the next song's opening notes.
 const beatPeriod=finalKind==="beat"&&a.beatConfidence>=.2&&
  b.beatConfidence>=.2?60/bpm:null;
 const beatAnchor=beatPeriod&&Number.isFinite(a.beatAnchor)?a.beatAnchor:null;
 const nextBeat=beatPeriod&&Number.isFinite(b.introBeat)?b.introBeat-entry:null;
 return {...common,begin,end,fade:effectiveFade,kind:finalKind,tempo,gain,
  beatPeriod,beatAnchor,nextBeat,
  score:notes.score===null?null:Math.round(notes.score*100)};
}
// Circle of fifths/Camelot: minor A, major B.
const CAM_A=[5,12,7,2,9,4,11,6,1,8,3,10],CAM_B=[8,3,10,5,12,7,2,9,4,11,6,1];
function camelotEstimate(ch){
 if(!Array.isArray(ch)||ch.length!==12||ch.some(v=>!Number.isFinite(v)))return null;
 const avg=ch.reduce((s,v)=>s+v,0)/12;
 const norm=Math.hypot(...ch.map(v=>v-avg));
 if(norm<.014)return null;
 const profiles=[
  ["B",[6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88]],
  ["A",[6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17]]];
 const guesses=[];
 for(const [mode,p] of profiles){
  const mean=p.reduce((s,v)=>s+v,0)/12;
  const denom=norm*Math.hypot(...p.map(v=>v-mean));
  for(let pitch=0;pitch<12;pitch++){
   let score=0;
   for(let j=0;j<12;j++)score+=(ch[(j+pitch)%12]-avg)*(p[j]-mean);
   guesses.push({mode,pitch,score:score/(denom||1)});
  }
 }
 guesses.sort((a,b)=>b.score-a.score);
 const best=guesses[0],second=guesses[1];
 if(best.score<.25)return null;
 const confidence=clamp((best.score-.18)*1.15+(best.score-second.score)*1.4,0,1);
 return {code:String((best.mode==="A"?CAM_A:CAM_B)[best.pitch])+best.mode,
  mode:best.mode,pitch:best.pitch,confidence};
}
function keyGuess(ch){
 const k=camelotEstimate(ch);
 return k?KEY_NAMES[k.pitch]+(k.mode==="A"?" minore":" maggiore")+
  " · "+k.code+" (stima)":null;
}
function camelotMatch(a,b){
 const key=x=>{
  const v=x?.camelot;
  if(typeof v==="string"&&/^(?:[1-9]|1[0-2])[AB]$/.test(v))
   return {code:v,confidence:1};
  if(v?.code&&/^(?:[1-9]|1[0-2])[AB]$/.test(v.code))return v;
  return camelotEstimate(x?.chroma);
 };
 const ka=key(a),kb=key(b);
 if(!ka||!kb)return {score:.5,weight:0};
 const delta=Math.abs(parseInt(ka.code,10)-parseInt(kb.code,10));
 const distance=Math.min(delta,12-delta),same=ka.code.slice(-1)===kb.code.slice(-1);
 const score=distance===0?(same?1:.97):distance===1?(same?.92:.55):
  distance===2?(same?.40:.24):.05;
 return {score,weight:.23*Math.min(clamp(ka.confidence??1,0,1),clamp(kb.confidence??1,0,1))};
}
function bpmGap(a,b){
 const bpmA=Number(a?.bpm),bpmB=Number(b?.bpm);
 if(!(bpmA>0&&bpmB>0))return Infinity;
 return Math.min(...[.5,1,2].map(scale=>Math.abs(bpmA-bpmB*scale)));
}


const desktopDspGraphs=new Map();
function releaseDesktopDsp(audio){
 const graph=desktopDspGraphs.get(audio);
 if(!graph)return;
 desktopDspGraphs.delete(audio);
 try{graph.source.disconnect()}catch(_){}
 for(const node of graph.nodes)try{node.disconnect()}catch(_){}
 try{graph.out.disconnect()}catch(_){}
}
// MediaElementAudioSource redirects the element permanently into WebAudio.
// Reuse the EXISTING running Music Box context, never create a new one.
// Keep it connected after adoption, disconnect only after song replacement.
function attachDesktopDsp(preview,seconds,beatMatched,revealPoint=null,softReveal=false,drumOnly=false){
 if(isIOS||preview?.crossOrigin!=="anonymous"||
    (dspMode==="off"&&!drumOnly&&Math.abs(dspBass)+Math.abs(dspMid)+Math.abs(dspTreble)<.05))
    return null;
 const ctx=bridge()?.mixRunningContext?.();
 if(!ctx||ctx.state!=="running"||
    typeof ctx.createMediaElementSource!=="function"||
    typeof ctx.createGain!=="function")return null;
 if(desktopDspGraphs.has(preview))return desktopDspGraphs.get(preview);
 let source=null,out=null;
 try{
  source=ctx.createMediaElementSource(preview);
  out=ctx.createGain();out.gain.value=1;
  const nodes=connectMixDsp(ctx,source,out,seconds,beatMatched,revealPoint,0,softReveal,drumOnly);
  if(drumOnly&&!nodes.length)throw Error("Low-pass safety filter unavailable");
  out.connect(ctx.destination);
  const graph={audio:preview,source,out,nodes};
  desktopDspGraphs.set(preview,graph);
  return graph;
 }catch(_){
  // A failed optional filter must not silence the new native MP3.
  try{if(source)source.connect(ctx.destination)}catch(e){}
  return null;
 }
}
function cleanupDesktopDsp(){
 const current=bridge()?.audio?.();
 for(const [player] of desktopDspGraphs)
  if(player!==current&&(player.paused||!player.src))releaseDesktopDsp(player);
}

function resetMobileFade(){
 if(mobileFading){
  const app=bridge(),audio=app?.audio();
  if(audio && app?.currentId()===mobileFadeTrack)
   try{audio.volume=app.volume?.()??1}catch(e){}
 }
 mobileFadeTrack="";mobileFading=false;
}
let mobileFading=false, mobileFadeTrack="";
let mobileActive=null;
let mobileMixLastBlocker="",mobileMixLastStartedAt=0;
function stopMobileMix(fadeSeconds=0){
 const act=mobileActive;mobileActive=null;
 if(!act)return;
 // A verified DJ reveal or vocal-underlay may duck the native player
 // even without the legacy strongBeatBridge flag. Always restore it
 // after cancelling the preview while the outgoing track is still main.
 if(act.strongBeatBridge||act.snap||
    (typeof mobileFading!=="undefined"&&mobileFading&&
     typeof mobileFadeTrack!=="undefined"&&mobileFadeTrack===act.fromId))
  resetMobileFade();
 const release=()=>{
  try{act.old?.removeEventListener?.("pause",act.onPause)}catch(e){}
  try{act.old?.removeEventListener?.("playing",act.onPlaying)}catch(e){}
  try{act.old?.removeEventListener?.("timeupdate",act.onProgress)}catch(e){}
  try{act.old?.removeEventListener?.("ended",act.onEnded)}catch(e){}
   try{act.old?.removeEventListener?.("seeking",act.onSeek)}catch(e){}
  try{act.source.onended=null;act.source.stop()}catch(e){}
  try{act.source.disconnect()}catch(e){}
  try{act.filter?.disconnect()}catch(e){}
  for(const node of act.dspNodes||[])try{node.disconnect()}catch(e){}
  try{act.gain.disconnect()}catch(e){}
 };
 if(fadeSeconds>0&&act.ctx.state==="running"){
  try{
   const now=act.ctx.currentTime;
   act.gain.gain.cancelScheduledValues(now);
   act.gain.gain.setValueAtTime(act.gain.gain.value,now);
   act.gain.gain.linearRampToValueAtTime(0,now+fadeSeconds);
   setTimeout(release,Math.ceil(fadeSeconds*1000)+35);
   return;
  }catch(e){}
 }
 release();
}
function startMobileMix(song,p,app,old){
 const current=app?.allTracks?.()?.find(t=>t.id===app.currentId?.());
 const urlCurrent=current&&(app.mixUrl?.(current)||current.url);
 const ending=current&&(cache.get(String(urlCurrent))||deepLookup(current));
 const lastLyricAt=app?.mixLyricCues?.(app.currentId?.())?.last;
 if(!isIOS||!enabled||!mobileOverlayEnabled||document.hidden||
    mobileActive||!mobileMixAllowed(p,ending,lastLyricAt)||
    (p.kind!=="snap"&&old.currentTime<p.safeOutroAt-.1)){
   mobileMixLastBlocker="Transizione non consentita: protezione vocale o pagina inattiva";
   return false;
 }
 const ctx=app.mixRunningContext?.();
 const url=app.mixUrl?.(song)||song.url;
 const pair=app.currentId()+"|"+song.id;
 if(Date.now()<(mobileOverlayFailures.get(pair)||0)){
   mobileMixLastBlocker="Motore Safari temporaneamente indisponibile";
   return false;
 }
 const rawClip=mobileIntroClips.get(String(url));
 const needsStretch=p.measuredFullBeat&&Math.abs(p.tempo-1)>.002;
 const clip=needsStretch&&rawClip?window.MusicBoxStretch?.get?.(rawClip,p):rawClip;
 if(!ctx||ctx.state!=="running"){
   mobileMixLastBlocker="WebAudio inattivo: tocca Play con schermo acceso";
   return false;
 }
 if(!clip){
   mobileMixLastBlocker="Anteprima MP3 non ancora pronta";
   return false;
 }
 let source=null,gain=null,filter=null,dspNodes=[];
 try{
  const offset=Math.max(0,p.entry-clip.start);
  const frames=clip.channels[0].length;
  const secondsLeft=p.end-old.currentTime;
  // Do not start a crossfade so late that it would cut the next song.
  // A 2.35-second quiet fade used to have a ~200ms start window.
  // Safari needs at least 1.25s remaining to finish a late, safe blend.
  if(secondsLeft<(p.kind==="snap"?.30:p.mobileSilentBridge?.36:1.25)||
     (frames/clip.rate-offset)<secondsLeft+.3){
   mobileMixLastBlocker="Punto di mix perso o introduzione troppo corta";
   return false;
  }
  const buf=ctx.createBuffer(clip.channels.length,frames,clip.rate);
  for(let c=0;c<clip.channels.length;c++)buf.copyToChannel(clip.channels[c],c);
  source=ctx.createBufferSource();gain=ctx.createGain();
  source.buffer=buf;
  // Keep Safari's native media output untouched; route only the intro clip.
  gain.connect(ctx.destination);
  // Schedule at a measured beat phase if it costs less than 230 ms.
  // Never seek into the incoming song to fake musical alignment.
  const period=Number(p.beatPeriod);
  const rate=source.playbackRate;
  const programmableRate=!!rate&&
    typeof rate.setValueAtTime==="function"&&
    typeof rate.linearRampToValueAtTime==="function";
  const requested=programmableRate?
    clamp(Number(p.tempo)||1,p.measuredFullBeat?.95:.97,p.measuredFullBeat?1.05:1.03):1;
  // The incoming beat offset is in MP3 seconds, not wall-clock seconds.
  const incomingBeat=Number(p.nextBeat)/requested;
  const phase=Number.isFinite(period)&&period>.20&&
    Number.isFinite(p.beatAnchor)&&Number.isFinite(incomingBeat)?
    ((p.beatAnchor-old.currentTime-incomingBeat)%period+period)%period:0;
  // Never replace a failed beat-phase alignment with an off-beat
  // overlay. Safari cannot schedule a half-second corrective start
  // during a 0.6s snap. Let the native song continue instead.
  const syncMeasured=Number.isFinite(period)&&period>.20&&
    Number.isFinite(p.beatAnchor)&&Number.isFinite(p.nextBeat);
  // iPhone's 650 ms timer often notices a long matched-bar cue between
  // beats. Rather than rejecting a VALID early bar, let Web Audio start
  // the incoming MP3 on the NEXT exact beat (up to one beat period later).
  // Short snaps retain their tighter 190 ms protection.
  const maxBeatWait=(p.kind==="underlay"||
    p.kind==="beat"&&p.measuredBeatBridge===true)?
    Math.min(.65,period):.19;
  if(syncMeasured&&["beat","snap","phrase","underlay"].includes(p.kind)&&
     phase>maxBeatWait&&period-phase>.045){
   mobileMixLastBlocker="Beat reali fuori fase: passo al brano senza sovrapporli";
   return false;
  }
  const fullDelay=p.measuredFullBeat?p.begin-old.currentTime:null;
  if(p.measuredFullBeat&&(!Number.isFinite(fullDelay)||fullDelay<-.065||fullDelay>.55)){
   mobileMixLastBlocker="Finestra PCM completa persa: mantengo il brano originale";
   return false;
  }
  const delay=p.measuredFullBeat?Math.max(0,fullDelay):
   syncMeasured&&phase>.008&&phase<=maxBeatWait?phase:0;
  if(syncMeasured&&
     secondsLeft-delay<(p.kind==="beat"?Math.max(2.8,p.fade*.57):.48)){
   mobileMixLastBlocker="Beat allineato troppo tardi: lascio il finale integro";
   return false;
  }
  const startedAt=ctx.currentTime+delay;
  const djRevealAt=p.nativeTailFullBeat?null:djImpactBeatPoint(p,Math.min(p.fade,secondsLeft-delay));
  const softReveal=djSoftRevealReady(p,Math.min(p.fade,secondsLeft-delay));
  // The rendered full-band certificate describes the original signal.
  // Optional boosts/filters would change both its attacks and peak bound.
  dspNodes=p.measuredFullBeat?[]:connectMixDsp(ctx,source,gain,
    Math.max(.4,Math.min(p.fade,secondsLeft-delay)),
    !!p.measuredBeatBridge,djRevealAt,delay,softReveal,!!p.drumOnlyUnderlay);
  if(p.drumOnlyUnderlay&&!dspNodes.length)
   throw Error("Low-pass filter unavailable for protected drum entrance");
  const ramp=Number.isFinite(djRevealAt)?
   Math.max(.9,Math.min(p.fade,secondsLeft-delay-.14)):
   p.vocalBeatUnderlay?
   Math.max(.35,secondsLeft-delay-.12):
   p.kind==="snap"?Math.max(.23,Math.min(.40,secondsLeft-delay-.08)):
   p.mobileSilentBridge?clamp(secondsLeft*.70,.22,.95):
   Math.max(.9,Math.min(p.fade*.72,secondsLeft-delay-.25));
  gain.gain.setValueAtTime(0,ctx.currentTime);
  // If the outgoing vocal was not scanned, NEVER duck the old song.
  // Keep the matched subsecond drum preview quiet instead.
  const lowPreview=p.kind==="snap"&&!p.voiceVerifiedMicroBridge;
  const target=clamp(app.volume?.()??1,0,1)*
   (p.nativeTailFullBeat?.33:Number.isFinite(djRevealAt)?.78:p.postMusicalTailUnderlay?.72:p.subduedRhythmicUnderlay?(p.underlayVolume||.24):p.rhythmicGridJoin&&lowPreview?.55:
    lowPreview?.43:p.kind==="snap"?.80:p.strongBeatBridge?.60:.86);
  // Spotify-style envelopes: beat/equal power, fade/linear, rise/slow
  // start. If the iOS WebAudio implementation lacks curves, fall back
  // to a simple safe linear ramp.
  if(typeof gain.gain.setValueCurveAtTime==="function"){
   try{
    const shape=new Float32Array(48);
    for(let i=0;i<shape.length;i++){
     const u=i/(shape.length-1);
     const singerEnd=(Number(p.vocalEndAt)-old.currentTime)/
       Math.max(.35,ramp);
     const postSinger=clamp((u-singerEnd-.02)/
       Math.max(.05,1-singerEnd-.02),0,1);
     const proportion=p.nativeTailFullBeat?Math.sin(Math.min(1,u*1.5)*Math.PI/2):Number.isFinite(djRevealAt)?
       djImpactEnvelope(u,djRevealAt).inGain:
      softReveal?djSoftFocusEnvelope(u):
      p.vocalBeatUnderlay?
       (u<=singerEnd+.02?.10+.23*clamp(u/.20,0,1):
        .33+.67*Math.sin(postSinger*Math.PI/2)):
       p.softTailTrim?Math.sin(Math.pow(u,.65)*Math.PI/2):
       p.kind==="rise"?Math.pow(u,1.7):
       p.kind==="beat"?Math.sin(u*Math.PI/2):u;
     shape[i]=target*proportion;
    }
    gain.gain.setValueCurveAtTime(shape,startedAt,ramp);
   }catch(e){gain.gain.linearRampToValueAtTime(target,startedAt+ramp)}
  }else if(Number.isFinite(djRevealAt)){
   const late=Math.min(.995,djRevealAt+Math.min(.22,(1-djRevealAt)*.67));
   gain.gain.setValueAtTime(0,startedAt);
   gain.gain.linearRampToValueAtTime(target*.38,startedAt+ramp*djRevealAt);
   gain.gain.linearRampToValueAtTime(target*.93,startedAt+ramp*late);
   gain.gain.linearRampToValueAtTime(target,startedAt+ramp);
  }else if(softReveal){
   // Early real-music arrival also on WebAudio without curve support.
   gain.gain.setValueAtTime(0,startedAt);
   gain.gain.linearRampToValueAtTime(target*.78,startedAt+ramp*.42);
   gain.gain.linearRampToValueAtTime(target,startedAt+ramp);
  }else gain.gain.linearRampToValueAtTime(
   p.vocalBeatUnderlay?target*.28:target,startedAt+ramp);
  // Make the measured BPM adjustment actually audible on iPhone.
  // The last beat of the preview is always back to original speed,
  // so the native handoff has no permanent pitch/rate discontinuity.
  let rateSpeed=clip.pitchPreserved?clip.rateSpeed:1,
   rateHold=clip.pitchPreserved?clip.rateHold:0,rateRamp=clip.pitchPreserved?clip.rateRamp:0;
  if(!clip.pitchPreserved&&programmableRate&&Math.abs(requested-1)>.002){
   rateSpeed=requested;
   const audible=Math.min(p.fade,secondsLeft-delay);
   // Keep matching beats stable until the last 28% of the overlap,
   // then ease to original playback speed before native handoff.
   rateHold=Math.max(.12,audible*.72);
   rateRamp=Math.max(.10,audible-rateHold);
   rate.setValueAtTime(requested,startedAt);
   rate.setValueAtTime(requested,startedAt+rateHold);
   rate.linearRampToValueAtTime(1,startedAt+rateHold+rateRamp);
  }
  source.start(startedAt,offset);
  mobileMixLastBlocker="";mobileMixLastStartedAt=Date.now();
  const onPause=()=>{
   if(mobileActive?.old!==old||mobileActive.handingOff)return;
   // Natural EOF is not a user's pause: the DJ preview must continue
   // while Safari opens the new native media element.
   if(old.ended)handoffMobileMix(app);
   else stopMobileMix();
  };
  const onPlaying=()=>{
   if(mobileActive?.handingOff)finishMobileMix(app);
  };
  const onProgress=()=>{
   if(mobileActive?.source===source&&!mobileActive.handingOff&&
      old.currentTime>=mobileActive.end-.04&&(!mobileActive.nativeTailFullBeat||old.ended))handoffMobileMix(app);
  };
  const onEnded=()=>{
   if(mobileActive?.source===source&&!mobileActive.handingOff)
    handoffMobileMix(app);
  };
  const onSeek=()=>{
   if(mobileActive?.source===source&&!mobileActive.handingOff)stopMobileMix();
  };
  mobileActive={source,gain,filter,dspNodes,ctx,fromId:app.currentId(),track:song,
   nativeTailFullBeat:!!p.nativeTailFullBeat,
   vocalBeatUnderlay:!!p.vocalBeatUnderlay,vocalEndAt:Number(p.vocalEndAt),
   entry:p.entry,started:startedAt,audioStartedAt:old.currentTime+delay,
   end:p.end,old,onPause,onPlaying,onProgress,onEnded,onSeek,handingOff:false,
   handoffAt:0,nativeRetryCount:0,nativeRetryAt:0,rateSpeed,rateHold,rateRamp,
   clipEnd:startedAt+frames/clip.rate-offset-
     (clip.pitchPreserved?0:(rateSpeed-1)*(rateHold+rateRamp/2)),
   lastCtxTime:ctx.currentTime,lastAudioTime:old.currentTime,
   djRevealAt,strongBeatBridge:!!p.strongBeatBridge,snap:p.kind==="snap",
   vocalSafe:!lowPreview&&!p.nativeTailFullBeat};
  old.addEventListener?.("pause",onPause);
  old.addEventListener?.("playing",onPlaying);
  old.addEventListener?.("timeupdate",onProgress);
  old.addEventListener?.("ended",onEnded);
  old.addEventListener?.("seeking",onSeek);
  source.onended=()=>{
   if(mobileActive?.source===source&&!mobileActive.handingOff)stopMobileMix();
  };
  // Safari WebAudio source.start succeeded: this is real overlap evidence.
  try{window.dispatchEvent(new CustomEvent("musicbox:mix-overlap",{detail:{
   device:"iphone",fromId:mobileActive.fromId,toId:song.id,
   kind:p.kind,actualAt:old.currentTime,cueAt:p.begin,
   entry:p.entry,fade:p.fade
  }}))}catch(_){}
  return true;
 }catch(e){
  mobileMixLastBlocker="Safari ha rifiutato il secondo audio: "+
   String(e?.message||"avvio non consentito").slice(0,120);
  mobileOverlayFailures.set(pair,Date.now()+30000);
  try{source?.stop()}catch(_){}
  try{source?.disconnect()}catch(_){}
  try{filter?.disconnect()}catch(_){}
  for(const node of dspNodes)try{node.disconnect()}catch(_){}
  try{gain?.disconnect()}catch(_){}
  stopMobileMix();
  return false;
 }
}
// Convert the WebAudio wall-clock to actual MP3 playhead seconds.
// During a small BPM match the preview starts at up to +/-3% speed and
// returns smoothly to 1x before the native iPhone player takes over.
function mobilePlayedSeconds(act){
 const elapsed=Math.max(0,act.ctx.currentTime-act.started);
 const speed=Number(act.rateSpeed)||1;
 const hold=Math.max(0,Number(act.rateHold)||0);
 const ramp=Math.max(0,Number(act.rateRamp)||0);
 if(!Number.isFinite(speed)||speed<=0||speed===1)return elapsed;
 // Safari holds the adjusted BPM first, then eases the LAST part back
 // to 1x. The old formula integrated the ramp from t=0, causing a
 // false native seek / audible rewind during the iPhone handoff.
 if(elapsed<=hold)return speed*elapsed;
 const t=elapsed-hold;
 if(ramp>0&&t<ramp)return speed*hold+speed*t+
  (1-speed)*t*t/(2*ramp);
 return elapsed+(speed-1)*(hold+ramp/2);
}
// Safari may report readyState 2 even though the native MP3's early
// seconds are buffered. Repair the handoff only at a seekable, buffered point.
function mobileNativeSeekReady(audio,at){
 if(!audio||audio.seeking||audio.readyState<2||
    !audio.seekable?.length||!Number.isFinite(at))return false;
 // HAVE_FUTURE_DATA certifies the current playback position, NOT a remote seek.
 // On Safari a seek into unbuffered MP3 can stall or restart at 0:00.
 // All readyState levels must prove the target is seekable and buffered.
 try{
  let seekable=false;
  for(let i=0;i<audio.seekable.length;i++){
   if(audio.seekable.start(i)<=at+.08&&audio.seekable.end(i)>=at-.08){
    seekable=true;break;
   }
  }
  if(!seekable)return false;
  // A seek outside buffered audio can stall Safari and restart at zero.
  for(let i=0;i<(audio.buffered?.length||0);i++){
   if(audio.buffered.start(i)<=at&&audio.buffered.end(i)>=at+.35)
    return true;
  }
 }catch(_){}
 return false;
}
function finishMobileMix(app){
  const act=mobileActive;
  if(!act||!act.handingOff)return;
  const audio=app?.audio?.();
  if(!audio||app.currentId()!==act.track.id){
   if(Date.now()>=act.timeoutAt)stopMobileMix();
   return;
  }
  // Honour explicit pauses, and retry a stalled native handoff at most twice.
  if(app.wantsPlayback?.()===false){stopMobileMix();return}
  if(audio.paused&&Date.now()-act.handoffAt>=850&&
     Date.now()<act.timeoutAt-1000&&(act.nativeRetryCount||0)<2&&
     Date.now()-(act.nativeRetryAt||0)>=1200){
   act.nativeRetryCount=(act.nativeRetryCount||0)+1;
   act.nativeRetryAt=Date.now();
   try{Promise.resolve(app.playCurrent?.()).catch(()=>{})}catch(_){}
  }
  // A second forced seek before Safari has really decoded the native MP3
  // caused buffering pauses and rewinds to 0:00. Keep the audible preview
  // until the new native clock is verified to be moving at the right place.
  if(!audio.paused&&audio.readyState>=2&&!audio.seeking){
   const heard=act.entry+mobilePlayedSeconds(act);
   if(!act.nativeSyncDone){
    const drift=heard-audio.currentTime;
    if(!Number.isFinite(drift))return;
    if(Math.abs(drift)>.85){
     // Correct at most once, and only after the source is seekable and
     // playable; never seek repeatedly across waiting/timeupdate events.
     const correctionAt=Math.min(heard,
        Math.max(0,(audio.duration||Infinity)-.5));
       if(!act.nativeRepairAttempted&&
          mobileNativeSeekReady(audio,correctionAt)){
        act.nativeRepairAttempted=true;
        try{audio.currentTime=correctionAt}catch(_){}
     }
     return;
    }
    act.nativeSyncDone=true;
    act.nativeSyncAt=Date.now();
    act.nativeSyncTime=audio.currentTime;
    return;
   }
   if(audio.currentTime<act.nativeSyncTime-.7){
    act.nativeSyncDone=false;return;
   }
   if(Date.now()-act.nativeSyncAt>=250&&
      audio.currentTime-act.nativeSyncTime>=.15&&
      Math.abs(heard-audio.currentTime)<=1.5){
    stopMobileMix(.20);
    return;
   }
  }
  // The fallback stays bounded by the real decoded buffer, not an
  // arbitrary eight seconds which could cause a silent handoff.
  if(Date.now()>=act.timeoutAt||
     act.ctx.currentTime>=act.clipEnd-.35){
   // Do not resurrect a headset pause; recover only when the native
   // successor is still stopped despite the listener's Play intention.
   const recover=app?.currentId?.()===act.track.id&&
    app?.wantsPlayback?.()===true&&(audio.paused||audio.readyState<2);
   stopMobileMix();
   if(recover)try{Promise.resolve(app.playCurrent?.()).catch(()=>{})}catch(_){}
  }
 }
 function handoffMobileMix(app){
 const act=mobileActive;
 if(!act||act.handingOff)return;
 if(!app||app.currentId()!==act.fromId||
    app.mixNext()?.id!==act.track.id){stopMobileMix();return}
 // If WebAudio stopped progressing while the HTML player continued, never
 // hand off based on a stale preview position.
 const mediaElapsed=act.old.currentTime-act.audioStartedAt;
 const overlayElapsed=act.ctx.currentTime-act.started;
 if(act.ctx.state!=="running"||Math.abs(mediaElapsed-overlayElapsed)>.85){
  stopMobileMix();return;
 }
 act.handingOff=true;act.handoffAt=Date.now();
  act.timeoutAt=Date.now()+Math.max(1000,Math.min(15000,
   (act.clipEnd-act.ctx.currentTime-.4)*1000));
  act.nativeSyncDone=false;act.nativeRepairAttempted=false;
  act.nativeRetryCount=0;act.nativeRetryAt=0;
  const position=act.entry+mobilePlayedSeconds(act);
 Promise.resolve(app.mixHandoff(act.track.id,position))
  .catch(()=>stopMobileMix());
}
let prepared=null;
// 350ms ticks can miss sub-second junctions. Run the fast clock only
// when a beat-compatible junction is imminent and the page is visible.
let snapPrecisionTimer=null;
function stopSnapPrecision(){
 if(snapPrecisionTimer!==null){clearInterval(snapPrecisionTimer);snapPrecisionTimer=null}
}
function armSnapPrecision(audio,id){
 // Safari may tick at 650ms when a short measured quiet fade has less
 // than a second to start; arm the accurate pre-roll for that cue too.
 const eligible=!!plan&&(plan.kind==="snap"||plan.kind==="underlay"||plan.measuredFinalImpact===true||
  (isIOS&&["beat","soft","fade","rise"].includes(plan.kind)));
 if(!eligible||mixing||!audio||audio.paused||document.hidden||
    audio.currentTime<plan.begin-3||audio.currentTime>=plan.end){
  stopSnapPrecision();return;
 }
 if(snapPrecisionTimer!==null)return;
 snapPrecisionTimer=setInterval(()=>{
  const app=bridge(),a=app?.audio?.();
  const stillEligible=!!plan&&(plan.kind==="snap"||plan.kind==="underlay"||plan.measuredFinalImpact===true||
   (isIOS&&["beat","soft","fade","rise"].includes(plan.kind)));
  if(!enabled||!a||a!==audio||app?.currentId?.()!==id||
     !stillEligible||a.paused||a.currentTime>=plan.end||
     document.hidden||mixing){
   stopSnapPrecision();return;
  }
  try{tick()}catch(_){stopSnapPrecision()}
 },95);
}
function dropPrepared(){
 if(!prepared)return;
 const p=prepared;prepared=null;
 try{p.audio.pause();p.audio.removeAttribute("src");p.audio.load()}catch(e){}
}
function cancel(){
 stopSnapPrecision();
 stopMobileMix();
 resetMobileFade();
 window.MusicBoxVocalStems?.stop?.();
 if(active){
  const act=active;active=null;
  act.cleanup?.();
  if(act.timer)clearTimeout(act.timer);
  if(act.stem)window.MusicBoxVocalStems?.release?.(act.stem);
  try{act.upcoming.pause();act.upcoming.removeAttribute("src");act.upcoming.load()}catch(e){}
  if(act.upcoming!==bridge()?.audio?.())releaseDesktopDsp(act.upcoming);
  try{act.original.volume=bridge()?.volume?.()??1}catch(e){}
 }
 dropPrepared();
 mixing=false;
}
function claimLiveTransitionEOF(app,audio,id){
 if(!audio?.ended||audio.seeking||app?.audio?.()!==audio||app.currentId?.()!==id)return false;
 const target=app.mixNext?.()?.id;
 const desktop=active&&(active.nativeTailFullBeat||active.subduedRhythmicUnderlay||active.postMusicalTailUnderlay||active.measuredReleaseLeadIn)&&
  active.original===audio&&active.fromId===id&&active.track.id===target;
 const mobile=mobileActive?.nativeTailFullBeat&&mobileActive.old===audio&&mobileActive.fromId===id&&mobileActive.track.id===target;
 return !!(desktop||mobile)&&naturalEndHandoff();
}
// Native-only natural tail: no Web Audio decoding, stretch, gain envelope,
// low-pass intro or binary decoder switch. Existing queue adoption owns EOF.
// This class has no rhythmic phase to preserve: both originals stay at unity.
// A late launch may use only a SUBSET of the independently near-silent suffix,
// leaving >=750 ms of meaningful original intro plus 100 ms decoder margin.
// Beat, partial, unknown-clock and unsupported evidence keep their old bounds.
function nativeCleanLaunchLimit(p){
 const legacy=Number(p?.begin)+.08,e=p?.nativeCleanEvidence,screen=e?.introductionExposure;
 if(!p?.nativeCleanTail||p.measuredFullBeat||p.metricalRhythmic||p.entry!==0||p.tempo!==1||p.gain!==1||
    e?.sourceSha!==p.sourceSha||e?.targetSha!==p.targetSha||
    e.sourceUnityThroughEOF!==true||e.incomingUnityFromZero!==true||
    screen?.accepted!==true||screen.method!=='rendered-introduction-band-masking-screen-v2'||
    screen.sourceSha!==p.sourceSha||screen.targetSha!==p.targetSha||
    screen.protocol?.windowSeconds!==.25||screen.protocol?.minimumOriginalRms!==.001||
    !Array.isArray(e.nativeMeasurements)||e.nativeMeasurements.length!==8||
    new Set(e.nativeMeasurements.map(m=>m.platform+'/'+m.browser+'/'+m.rate)).size!==8||
    e.nativeMeasurements.some(m=>!['linux','darwin'].includes(m.platform)||!['chromium','webkit'].includes(m.browser)||![44100,48000].includes(m.rate)||
      ![m.sourceTailPeak,m.sourceTailRmsMax,m.targetNativeOverlapPeak,m.targetDecodedOffset,m.targetMediaOffset].every(Number.isFinite)||m.sourceTailPeak<0||m.sourceTailPeak>.001||
      m.sourceTailRmsMax<0||Math.SQRT2*m.sourceTailRmsMax>.0001||m.targetDecodedOffset<0||m.targetMediaOffset<0||m.targetDecodedOffset>.1||m.targetMediaOffset>.1||m.targetNativeOverlapPeak<0||m.targetNativeOverlapPeak+m.sourceTailPeak>.96)||
    !Array.isArray(screen.rows))return legacy;
 let through=0,meaningful=0;
 for(const row of screen.rows){
  if(![row.at,row.originalAt,row.originalRms].every(Number.isFinite)||Math.abs(row.at-through)>.000001||Math.abs(row.originalAt-row.at)>.000001||
     !Number.isFinite(row.originalRms)||row.originalRms<0||row.obscured!==false)return legacy;
  through+=.25;if(through>p.fade+.000001)break;
  if(row.originalRms>=.001)meaningful+=.25;
  if(meaningful>=.75){
   // The maximum declared target priming is a conservative native-zero lead.
   const priming=Math.max(0,...e.nativeMeasurements.map(m=>m.targetDecodedOffset||0),...e.nativeMeasurements.map(m=>m.targetMediaOffset||0));
   return Math.max(legacy,p.end-through-.1-priming);
  }
 }
 return legacy;
}
function beginNativeCleanTail(app,old,next,p){
 if(isIOS||active||mixing||document.hidden||typeof app.mixAdoptHandoff!=='function'||
    !prepared?.ready||prepared.failed||prepared.id!==next.id||prepared.fromId!==app.currentId()||
    prepared.naturalEntry!==0||old.paused||old.seeking)return false;
 const sourceClock=()=>window.MusicBoxCompositeMix?.nativeClockOffset?.(p.nativeCleanEvidence?.sourceClock,p.sourceSha,old.duration);
 const offset=sourceClock(),latest=nativeCleanLaunchLimit(p);
 if(offset==null||old.currentTime<p.begin+offset-3||old.currentTime>latest+offset)return false;
 const incoming=prepared.audio;
 const targetClock=()=>['original-native-near-silent-tail-v2','original-native-near-silent-tail-v3'].includes(p.nativeCleanEvidence?.method)?
  window.MusicBoxCompositeMix?.nativeClockOffset?.(p.nativeCleanEvidence.targetClock,p.targetSha,incoming.duration):
  (Number.isFinite(incoming.duration)&&Math.abs(incoming.duration-p.targetDuration)<=.002?0:null);
 if(!incoming.paused||incoming.seeking||incoming.currentTime>.02||incoming.readyState<2||
    targetClock()==null)return false;
 const act={original:old,upcoming:incoming,track:next,fromId:app.currentId(),entry:0,
  nativeTailFullBeat:true,nativeCleanTail:true,kind:'postlude',fade:p.fade,handingOff:false,timer:null};
 active=act;mixing=true;prepared=null;
 const abort=()=>{if(active===act)cancel()};
 const pause=()=>{if(!act.handingOff&&!old.ended)abort()};
 old.addEventListener('pause',pause);old.addEventListener('seeking',abort);
 act.cleanup=()=>{old.removeEventListener('pause',pause);old.removeEventListener('seeking',abort)};
 const advance=()=>{
  if(active!==act)return;
  if(document.hidden||old.seeking||app.audio()!==old||app.currentId()!==act.fromId||
     app.mixNext?.()?.id!==next.id||window.MusicBoxRoom?.isActive?.()||
     app.mixSourceMatches?.(act.fromId,old)!==true){abort();return;}
  if(act.playPending){
   if(performance.now()-act.playRequestedAt>500){abort();return;}
  }else if(act.started){
   if(incoming.paused||incoming.error){abort();return;}
   incoming.volume=clamp(Number(app.volume())||0,0,1);
   if(old.ended){handoff();return;}
  }else if(old.currentTime>=p.begin+offset){
   if(old.currentTime>latest+offset||sourceClock()!==offset||targetClock()==null||incoming.seeking||incoming.currentTime>.02||incoming.readyState<2){abort();return;}
   act.fade=Math.min(p.fade,p.end+offset-old.currentTime);act.actualBegin=old.currentTime;
   incoming.volume=clamp(Number(app.volume())||0,0,1);incoming.playbackRate=1;
   act.playPending=true;act.playRequestedAt=performance.now();
   Promise.resolve(incoming.play()).then(()=>{if(active===act){act.playPending=false;act.started=true;act.at=performance.now()}}).catch(abort);
  }
  act.timer=setTimeout(advance,20);
 };
 advance();return true;
}
// The normal Music Box EOF path already skips VERIFIED digital intro silence.
// Its prebuffered DJ path must use exactly the same conservative entry.
// Never skip an audible pad, lyric, first beat or unanalysed introduction.
function certifiedNaturalIntroEntry(song,app){
 const url=app?.mixUrl?.(song)||song?.url;
 const info=url&&(cache.get(String(url))||deepLookup(song));
 const at=musicalIntroEntry(info),first=Number(info?.first);
 if(!info||info.durationMismatch===true||
    !Number.isFinite(at)||at<.35||at>18||
    !Number.isFinite(first)||first<.85||
    first<at-.03||first-at>.55)return 0;
 return at;
}
function prepare(song,fromId,app){
 const url=app.mixUrl?.(song)||song.url;
 if(!url)return;
 const eofEntry=certifiedNaturalIntroEntry(song,app);
 // Seek the incoming song BEFORE its matching downbeat. Natural EOF may
 // skip only independently certified digital silence, never audible music.
 const plannedEntry=plan&&plan.kind!=="cut"&&Number.isFinite(plan.entry)?
  Math.max(0,Math.min(plan.structuralBeat?3600:18,plan.entry)):eofEntry;
 if(prepared?.id===song.id&&prepared.fromId===fromId&&prepared.url===url){
  // When analysis changes the cue, reposition the SAME buffered decoder.
  // Re-downloading or seeking during the final beat can stall the handoff.
  if(!prepared.failed||Date.now()-(prepared.failedAt||Date.now())<11000){
   prepared.retarget?.(plannedEntry,eofEntry);
   return;
  }
 }
 dropPrepared();
 const upcoming=new Audio();upcoming.preload="auto";upcoming.volume=0;
 const naturalEntry=plannedEntry;
 const p={id:song.id,fromId,url,audio:upcoming,ready:false,failed:false,
  naturalEntry,eofSafe:Math.abs(naturalEntry-eofEntry)<=.20,
  seekReady:naturalEntry===0,seekIssued:false};
 prepared=p;
 const markReady=()=>{
  if(prepared!==p||p.failed)return;
  p.ready=p.seekReady&&!upcoming.seeking&&upcoming.readyState>=2&&
   (!p.naturalEntry||Math.abs(upcoming.currentTime-p.naturalEntry)<=.55);
 };
 const preseek=()=>{
  if(prepared!==p||p.seekReady||p.seekIssued||upcoming.seeking||upcoming.readyState<1)return;
  p.seekIssued=true;
  try{
   upcoming.currentTime=p.naturalEntry;
   if(!upcoming.seeking&&Math.abs(upcoming.currentTime-p.naturalEntry)<=.20){
    p.seekReady=true;markReady();
   }
  }catch(e){
   // An MP3 source that cannot seek keeps its entire intro. The native
   // EOF handler remains available rather than claiming a ready preview.
   p.naturalEntry=0;p.seekReady=true;markReady();
  }
 };
 p.retarget=(entry,safeEOF)=>{
  if(prepared!==p||p.failed)return;
  const target=Math.max(0,Math.min(plan?.structuralBeat?3600:18,Number(entry)||0));
  p.eofSafe=Math.abs(target-(Number(safeEOF)||0))<=.20;
  if(Math.abs(p.naturalEntry-target)<=.06)return;
  p.naturalEntry=target;p.ready=false;p.seekReady=false;p.seekIssued=false;
  preseek();
 };
 upcoming.addEventListener("loadedmetadata",preseek,{once:true});
 upcoming.addEventListener("seeked",()=>{
  if(prepared!==p)return;
  p.seekReady=!!p.seekIssued&&
   Math.abs(upcoming.currentTime-p.naturalEntry)<=.35;
  if(!p.seekReady){p.seekIssued=false;preseek();return}
  markReady();
 });
 upcoming.addEventListener("canplay",()=>{preseek();markReady()});
 upcoming.addEventListener("error",()=>{
  if(prepared===p){p.failed=true;p.ready=false;p.failedAt=Date.now()}
 },{once:true});
 // Restrict WebAudio processing to audio hosts known to support CORS.
 // Configure before src, never during a seek or after buffering begins.
 if(!isIOS){
  try{
   const resolved=new URL(url,location.href);
   if(resolved.origin===location.origin||
      resolved.hostname==="raw.githubusercontent.com")
     upcoming.crossOrigin="anonymous";
  }catch(_){}
 }
 upcoming.src=url;
 try{upcoming.load()}catch(e){p.failed=true;p.failedAt=Date.now()}
 preseek();markReady();
}
// No verified musical match: use the ALREADY buffered next audio exactly
// at native EOF. Do not fade out the last kick or download the same MP3
// again. If prebuffer is absent, let the original ended handler run.
function naturalEndHandoff(certifiedSilentTail=false){
 if(window.MusicBoxCompositeMix?.owns?.(bridge()?.audio?.()))return true;
 // The app's native ended listener is registered before the overlay's.
 // Claim this exact EOF first; otherwise the generic queue would restart
 // the next track at its intro and discard the already-heard PCM buffer.
 if(typeof mobileActive!=="undefined"&&mobileActive?.nativeTailFullBeat&&mobileActive.old?.ended){
  const act=mobileActive,app=bridge();
  if(app?.audio?.()===act.old&&app.currentId?.()===act.fromId&&app.mixNext?.()?.id===act.track.id){
   if(act.handingOff)return true;
   const drift=(act.old.currentTime-act.audioStartedAt)-(act.ctx.currentTime-act.started);
   if(act.ctx.state==="running"&&Math.abs(drift)<=.85){handoffMobileMix(app);return true;}
   stopMobileMix();
  }
 }

 if((active?.nativeTailFullBeat||active?.subduedRhythmicUnderlay||active?.postMusicalTailUnderlay||
     active?.measuredReleaseLeadIn)&&
    active.original?.ended){
  const app=bridge();
  if(app?.audio?.()===active.original&&app.currentId?.()===active.fromId&&app.mixNext?.()?.id===active.track.id){
   if(active.handingOff)return true;
   if(active.nativeCleanTail&&(!active.started||active.upcoming.paused||active.upcoming.readyState<2)){cancel();return false;}
   handoff();return true;
  }
 }
 if(!enabled||isIOS||mixing||active||
    window.MusicBoxRoom?.isActive())return false;
 const app=bridge(),old=app?.audio?.(),fromId=app?.currentId?.();
 if(!fromId)return false;
 // An ended event can arrive while its successor has already started.
 if(naturalEndHandoff.inFlight===fromId)return true;
 const ended=!!old?.ended;
 if(!ended){
  if(!certifiedSilentTail)return false;
  const track=app?.allTracks?.()?.find(t=>t.id===fromId);
  const url=track&&(app.mixUrl?.(track)||track.url);
  const analysis=url&&(cache.get(String(url))||deepLookup(track));
  const lyric=app.mixLyricCues?.(fromId)?.last;
  // Full MP3 analysis verifies that the original is ALREADY digitally
  // silent. Never move a final beat, vocal or audible atmosphere.
  if(!certifiedTailSkip(analysis,old.duration,old.currentTime,lyric))return false;
 }
 const next=app?.mixNext?.(),p=prepared;
 if(!next||!p||p.fromId!==fromId||
    p.id!==next.id||!p.ready||p.failed||p.audio?.error||
    p.audio?.readyState<2||p.eofSafe===false||
    (p.naturalEntry>0&&(!p.seekReady||
      Math.abs(p.audio.currentTime-p.naturalEntry)>.55)))return false;
 const incoming=p.audio;
 prepared=null;
 naturalEndHandoff.inFlight=fromId;
 (async()=>{
  try{
   if(app.currentId?.()!==fromId||app.mixNext?.()?.id!==next.id)return;
   incoming.volume=clamp(app.volume?.()??1,0,1);
   await incoming.play();
   if(app.currentId?.()!==fromId||app.mixNext?.()?.id!==next.id){
    try{incoming.pause()}catch(_){}
    return;
   }
   const adopted=app.mixAdoptHandoff?.(next.id,incoming);
   if(!adopted)throw Error("Buffered player could not be adopted");
   await adopted;
   if(!ended)try{old.pause()}catch(_){}
   console.info("[Music Box DJ] Passaggio senza beatmatch · "+
    fromId+" → "+next.id+
    (ended?(p.naturalEntry>=.35?
       " (ingresso digitale muto misurato evitato)":
       " (fine naturale, nessun beatmatch verificato)"):
     " (coda digitalmente muta verificata evitata)"));
  }catch(error){
   try{incoming.pause()}catch(_){}
   if(app.currentId?.()===fromId)
    Promise.resolve().then(()=>{
     const latest=app.mixNext?.();
     if(latest&&app.currentId?.()===fromId)
      return app.mixHandoff(latest.id,latest.id===next.id?p.naturalEntry||0:0);
    }).catch(e=>console.warn("[Music Box DJ] Fine naturale: ripiego fallito",e));
  }finally{
   if(naturalEndHandoff.inFlight===fromId)
    naturalEndHandoff.inFlight="";
  }
 })();
 return true;
}

// An underlay deliberately plays the second MP3 at only 6-21% while the
// first track is still audible. On adoption that SAME audio element becomes
// the main player: without this post-EOF reveal the NEXT WHOLE SONG stays
// nearly silent. Reveal it only after the protected original has ended.
// Match the low-pass filter's existing ~380ms opening, with no gain jump.
function adoptedMixRevealGain(initial,progress){
 const start=clamp(Number(initial)||0,0,1),t=clamp(Number(progress)||0,0,1);
 const smooth=Math.sin(Math.pow(t,1.25)*Math.PI/2);
 return start+(1-start)*smooth;
}
function revealAdoptedMixAudio(audio,trackId,initialVolume,seconds=.78){
 const app=bridge(),target=Number(app?.volume?.());
 if(!audio||!app||app.audio?.()!==audio||app.currentId?.()!==trackId||
    !Number.isFinite(target))return;
 const initialFraction=target>.001?
   clamp(initialVolume/target,0,1):1;
 if(initialFraction>=.995){
  audio.volume=clamp(target,0,1);return;
 }
 const started=performance.now(),span=Math.max(350,seconds*1000);
 const update=()=>{
  const live=bridge();
  if(live?.audio?.()!==audio||live?.currentId?.()!==trackId)return;
  const currentTarget=clamp(Number(live.volume?.())||0,0,1);
  const progress=clamp((performance.now()-started)/span,0,1);
  // A pause/seek must not leave the resumed song permanently at 8%.
  if(audio.paused||audio.seeking||audio.ended){
   audio.volume=currentTarget;return;
  }
  audio.volume=currentTarget*adoptedMixRevealGain(initialFraction,progress);
  if(progress<1)setTimeout(update,45);
 };
 update();
}

function relaxAdoptedTempo(audio,trackId,initialRate){
 if(!Number.isFinite(initialRate))return;
 if(Math.abs(initialRate-1)<.001){
  // Phase feedback can leave 0.999x/1.000x even when the nominal tempo
  // is exactly one. Snap that residual to native speed; returning early
  // left the adopted recording permanently at the feedback rate.
  const live=bridge();
  if(live?.audio?.()===audio&&live.currentId?.()===trackId)audio.playbackRate=1;
  return;
 }
 const started=performance.now();
 const update=()=>{
  const live=bridge();
  if(live?.audio?.()!==audio||live.currentId?.()!==trackId)return;
  const t=clamp((performance.now()-started)/850,0,1);
  if(audio.paused||audio.seeking||audio.ended){audio.playbackRate=1;return;}
  const smooth=t*t*(3-2*t);
  audio.playbackRate=initialRate+(1-initialRate)*smooth;
  if(t<1)setTimeout(update,40);
 };
 update();
}
async function handoff(){
 const act=active;if(!act||act.handingOff)return;
 const app=bridge();
 if(!app||window.MusicBoxRoom?.isActive()||app.audio()!==act.original||
    app.currentId()!==act.fromId||app.mixNext()?.id!==act.track.id){cancel();return}
 const old=act.original,preview=act.upcoming,volume=app.volume();
 act.handingOff=true;
 // Desktop: hand the already playing, prebuffered audio to Music Box.
 // Re-loading and seeking that same MP3 is what caused a 1-3s pause.
 const canAdopt=Boolean(!isIOS&&typeof app.mixAdoptHandoff==="function"&&
    !preview.paused&&!preview.seeking&&preview.readyState>=2&&
    Number.isFinite(preview.currentTime)&&preview.currentTime>=act.entry+.10);
 if(canAdopt){
  try{
   const adopted=app.mixAdoptHandoff(act.track.id,preview);
   if(adopted&&app.currentId()===act.track.id&&app.audio()===preview){
    // The pre-EOF low-pass introduction can be almost inaudible by design.
    // Restore the real listening volume smoothly AFTER native adoption.
    // The old recording has already reached its protected natural EOF.
    const previewLevel=preview.volume,previewRate=preview.playbackRate;
    active=null;mixing=false;stopSnapPrecision();
    act.cleanup?.();
    if(act.timer)clearTimeout(act.timer);
    if(act.stem)window.MusicBoxVocalStems?.release?.(act.stem);
    window.MusicBoxVocalStems?.stop?.();
    try{old.pause()}catch(_){}
    try{old.removeAttribute("src");old.load()}catch(_){}
    releaseDesktopDsp(old);
    try{
     if(act.nativeTailFullBeat)relaxAdoptedTempo(preview,act.track.id,previewRate);
     revealAdoptedMixAudio(preview,act.track.id,previewLevel,
      act.subduedRhythmicUnderlay?.78:.48);
    }catch(_){
     // A failed optional gain ramp must never trigger a second MP3 load.
     try{preview.volume=clamp(volume,0,1)}catch(_){}
    }
    // No cancel(): that would pause/remove src from the NEW main player.
    Promise.resolve(adopted).catch(error=>console.warn(
     "[Music Box DJ] Errore dopo adozione audio",String(error?.message||error)));
    console.info("[Music Box DJ] Cambio continuo: riutilizzo del lettore gia in riproduzione",
     {outgoing:act.fromId,incoming:act.track.id,at:preview.currentTime});
    return;
   }
  }catch(error){
   console.warn("[Music Box DJ] Adozione audio non riuscita",String(error?.message||error));
  }
 }
 // Fallback when the already-playing preview cannot be adopted.
 // The NEXT native player is a different HTMLAudioElement. Never check,
 // seek or restore the outgoing player while the next one loads.
 const timeAtHandoff=Math.max(0,preview.currentTime||act.entry);
 const native=()=>app.currentId()===act.track.id?app.audio():null;
 let playJob;
 try{
  playJob=Promise.resolve(app.mixHandoff(act.track.id,timeAtHandoff));
  const successor=native();
  if(successor&&successor!==old&&successor!==preview)
   try{successor.volume=0}catch(_){}
  old.volume=0;
  const ready=()=>{
   const player=native();
   return !!(player&&player!==old&&player!==preview&&
    !player.paused&&player.readyState>=2&&!player.seeking);
  };
  let maxWait=0;
  while(active===act&&!ready()&&maxWait<45){
   if(app.wantsPlayback?.()===false){cancel();return}
   if(app.currentId()!==act.track.id){cancel();return}
   await new Promise(resolve=>setTimeout(resolve,100));
   maxWait++;
  }
  if(active!==act||app.currentId()!==act.track.id)return;
  if(!ready())
   await Promise.race([playJob.catch(()=>{}),new Promise(r=>setTimeout(r,600))]);
  if(ready()){
   const nextNative=native();
   // Correct the new decoder once only if its actual playhead differs.
   try{
    if(nextNative.seekable?.length&&Math.abs(nextNative.currentTime-preview.currentTime)>.35)
     nextNative.currentTime=Math.min(preview.currentTime,
      Math.max(0,(nextNative.duration||Infinity)-.5));
   }catch(_){}
   if(nextNative.seeking){
    await Promise.race([new Promise(resolve=>
      nextNative.addEventListener("seeked",resolve,{once:true})),
      new Promise(resolve=>setTimeout(resolve,1000))]);
   }
   if(active!==act||app.currentId()!==act.track.id)return;
   const t0=performance.now();
   while(active===act&&app.wantsPlayback?.()!==false&&performance.now()-t0<280){
    const p=clamp((performance.now()-t0)/280,0,1);
    nextNative.volume=volume*p;
    preview.volume=volume*(1-p);
    await new Promise(resolve=>setTimeout(resolve,35));
   }
   if(active===act)try{
    nextNative.volume=volume;
    preview.volume=0; // No residual preview when decoder handoff completes.
   }catch(_){}
  }else{
   const nextNative=native();
   if(nextNative&&nextNative!==old&&nextNative!==preview)
    try{nextNative.volume=volume}catch(_){}
   toast("Il lettore ha impiegato troppo a preparare il brano successivo.");
  }
 }catch(e){
  const nextNative=native();
  if(nextNative&&nextNative!==old&&nextNative!==preview)
   try{nextNative.volume=volume}catch(_){}
 }finally{
  if(active===act)cancel();
 }
}
// Bounded gain for a NON beatmatched early instrumental lead-in.
// Before last musical audio: next intro <= -12.8 dB, old stays 100%.
// After the last music: softly reach unity at native EOF for an
// adoption without an audible 0.2 -> 1.0 volume jump.
function measuredReleasePreviewGain(now,begin,last,end){
 if(![now,begin,last,end].every(Number.isFinite)||
    !(begin<last&&last<end))return 0;
 const before=clamp((now-begin)/Math.max(.35,last-begin),0,1);
 const after=clamp((now-last)/Math.max(.5,end-last),0,1);
 // Preserve the tested -12.8 dB cap while the old measured release
 // still sounds. The gentler curve is audible sooner, never louder.
 const preview=.23*Math.sin(Math.pow(before,.55)*Math.PI/2);
 return now<last?preview:.23+.77*Math.sin(after*Math.PI/2);
}
function mixCurve(kind,t,softTail=false){
 const time=clamp(t,0,1);
 let outGain=Math.cos(time*Math.PI/2),inGain=Math.sin(time*Math.PI/2);
 if(kind==="phrase"){
  // The old release kept the outgoing song at full volume until 72% and
  // then dropped it in ~0.7s: a perceptibly abrupt swap on busy outros.
  // This smooth, broad harmonic envelope lets the instruments exchange
  // energy over the matched measures, without a sudden amplitude step.
  const smooth=x=>{const v=clamp(x,0,1);return v*v*(3-2*v)};
  outGain=Math.cos(smooth((time-.25)/.75)*Math.PI/2);
  inGain=Math.sin(smooth(time)*Math.PI/2);
 }else if(kind==="quiet"){
  // A verified soft outro is already low: lift the next music earlier
  // instead of applying a linear fade to two near-silent signals.
  inGain=Math.sin(Math.pow(time,.58)*Math.PI/2);
 }else if(kind==="soft"){
  // Quiet releases let the next real music emerge earlier than a linear
  // fade, without pretending an unrelated pair shares a rhythmic grid.
  const rise=Math.pow(time,.66);
  outGain=Math.cos(rise*Math.PI/2);inGain=Math.sin(rise*Math.PI/2);
 }else if(kind==="fade"){outGain=1-time;inGain=time}
 else if(kind==="rise"){
  outGain=1-Math.pow(time,1.4);
  inGain=Math.pow(time,1.7);
 }
 if(softTail){outGain=1-time;inGain=Math.sin(Math.pow(time,.65)*Math.PI/2)}
 const guard=kind==="beat"?1-.12*Math.sin(Math.PI*time):kind==="phrase"?.93:1;
 return {outGain:outGain*guard,inGain:inGain*guard};
}
function continueQuietNative(app,audio,id,next,entry){
 if(!isIOS||entry!==0)return app.mixHandoff(next.id,entry);
 // This is a SINGLE native player, not the disabled dual-player adoption.
 // Drain the old pause event before replacing src, so its delayed event
 // cannot be mistaken for a headphone pause of the successor. Never seek.
 const owns=()=>app.audio?.()===audio&&app.currentId?.()===id;
 if(!owns()||audio.paused||app.wantsPlayback?.()===false)return Promise.resolve(false);
 return new Promise((resolve,reject)=>{
  const previousGuard=audio._mbCambioBrano;let closed=false,timer;
  const finish=ack=>{
   if(closed)return;closed=true;clearTimeout(timer);audio.removeEventListener('pause',onPause);
   if(!owns()){resolve(false);return}
   if(ack&&audio.paused&&app.wantsPlayback?.()!==false&&app.mixNext?.()?.id===next.id){
    const token={fromId:id,toId:next.id,at:audio.currentTime,url:audio.currentSrc||audio.src};
    audio._mbQuietNativeContinuation=token;
    Promise.resolve().then(()=>{
     if(!owns())return false;
     if(app.wantsPlayback?.()===false||app.mixNext?.()?.id!==next.id){
      audio._mbCambioBrano=previousGuard;
      if(app.wantsPlayback?.()!==false&&audio.paused&&!audio.ended)Promise.resolve(app.playCurrent?.()).catch(()=>{});
      return false;
     }
     return app.mixHandoff(next.id,0);
    }).then(value=>{
     // A declined handoff leaves the original paused. Restore only while
     // the same original still owns the player; a manual Pause still wins.
     if(owns()){
      audio._mbCambioBrano=previousGuard;
      if(app.wantsPlayback?.()!==false&&audio.paused&&!audio.ended)Promise.resolve(app.playCurrent?.()).catch(()=>{});
     }
     resolve(value);
    },error=>{
     if(owns()){
      audio._mbCambioBrano=previousGuard;
      if(app.wantsPlayback?.()!==false&&audio.paused&&!audio.ended)Promise.resolve(app.playCurrent?.()).catch(()=>{});
     }
     reject(error);
    }).finally(()=>{if(audio._mbQuietNativeContinuation===token)delete audio._mbQuietNativeContinuation});
    return;
   }
   audio._mbCambioBrano=previousGuard;
   // Queue changes retain the original decoder and playhead. Explicit Pause
   // wins; no stale candidate can consume the manual queue or restart music.
   if(app.wantsPlayback?.()!==false&&audio.paused&&!audio.ended)
    Promise.resolve(app.playCurrent?.()).catch(()=>{});
   resolve(false);
  };
  const onPause=()=>finish(true);
  audio.addEventListener('pause',onPause,{once:true});timer=setTimeout(()=>finish(false),750);
  audio._mbCambioBrano=true;
  try{audio.pause()}catch(_){finish(false)}
 });
}
function quietDirectHandoff(app,audio,id,next,entry,reason){
 const pair=id+"|"+next?.id;
 if(!app||!next||!audio||audio.paused||
    app.currentId()!==id||quietHandoffFor===pair||
    app.mixNext?.()?.id!==next.id||
    window.MusicBoxRoom?.isActive())return false;
 quietHandoffFor=pair;
 cancel();plannedFor=next.id;plan=null;
 console.info("[Music Box DJ] Finale misurato: avvio diretto del prossimo brano",
  {outgoing:id,incoming:next.id,reason});
 Promise.resolve().then(()=>{
  if(app.currentId?.()!==id||app.mixNext?.()?.id!==next.id)return;
  return continueQuietNative(app,audio,id,next,entry);
 })
  .catch(error=>console.warn("[Music Box DJ] Passaggio diretto non riuscito",String(error?.message||error)));
 return true;
}
// A phase offset over 420ms previously led to an OFF-BEAT start.
// Keep a measured beatmatch stable while BOTH audible songs carry drums.
// Returning to native speed from the first fade frame causes the kicks to
// drift apart before the outgoing recording finishes. Ease the last part
// instead, once its gain is already falling, so adoption is still at 1x.
function matchedTempoRate(tempo,progress){
 const measured=Number(tempo);
 if(!Number.isFinite(measured)||measured<=0)return 1;
 const reset=clamp((clamp(progress,0,1)-.72)/.28,0,1);
 const smooth=reset*reset*(3-2*reset);
 return 1+(measured-1)*(1-smooth);
}
// The crossfade follows the OUTGOING MP3 CLOCK, not performance.now().
// If either decoder stalls or the user seeks, abandon the optional overlay
// and keep the original player intact instead of completing an off-beat fade.
function djAudioClockProgress(oldNow,oldStart,newNow,newStart,tempo,duration){
 if(![oldNow,oldStart,newNow,newStart,duration].every(Number.isFinite)||
    duration<=0)return null;
 const rate=Number(tempo);
 if(!Number.isFinite(rate)||rate<.94||rate>1.06)return null;
 const oldElapsed=oldNow-oldStart;
 const newElapsed=(newNow-newStart)/rate;
 if(oldElapsed<-.08||newElapsed<-.08||
    Math.abs(oldElapsed-newElapsed)>.72)return null;
 return clamp(oldElapsed/duration,0,1);
}
function desktopBeatStartDelay(p,at){
 if(p?.measuredFullBeat===true){
  // This certificate describes exact PCM windows, not the next arbitrary
  // bar. Missing the start cannot move the mix into unverified harmony.
  if(!Number.isFinite(at)||!Number.isFinite(p.begin)||
     at>p.begin+.065||p.begin-at>.55)return null;
  return Math.max(0,p.begin-at);
 }
 if(!p||p.neutralAmbientUnderlay===true||p.measuredReleaseHandoff===true)return 0;
 // nextBeat is in original-file seconds, not post-playbackRate wall time.
 // Account for tempo scaling when scheduling the audible incoming kick.
 const playbackRate=Number.isFinite(p.tempo)&&p.tempo>=.95&&
    p.tempo<=1.05?p.tempo:1;
 // Schedule the real first incoming beat exactly at the last outgoing
 // impact, with a 95ms precision clock. Never "catch up" in dead air.
 if(p.measuredFinalImpact===true){
  const target=Number(p.finalImpactAt)-Number(p.nextBeat)/playbackRate;
  if(!Number.isFinite(target)||!Number.isFinite(at)||
     !Number.isFinite(p.end)||target>p.end-1.35||
     at>target+.085||target-at>1.6)return null;
  return Math.max(0,target-at);
 }
 if(!["beat","snap","phrase","underlay"].includes(p.kind))return 0;
 const period=Number(p.beatPeriod),out=Number(p.beatAnchor),
  incoming=Number(p.nextBeat)/playbackRate;
 if(!Number.isFinite(period)||period<.24||period>1.2||
    !Number.isFinite(out)||!Number.isFinite(incoming)||
    !Number.isFinite(at)||!Number.isFinite(p.end))return null;
 const phase=((out-at-incoming)%period+period)%period;
 const wait=phase<=.045||period-phase<=.045?0:phase;
 // A half-second correction on a subsecond snap is not a mix: it
 // starts late and makes unrelated kicks audible. Keep native playback.
 if(wait>(p.kind==="snap"?.19:.55))return null;
 if(at+wait>=p.end-(p.kind==="snap"?.36:1.2))return null;
 return wait;
}
// HTML decoders can acquire a small, constant clock offset during their
// first hardware buffers. Settle and, at most once, align ONLY the muted,
// already buffered incoming decoder. Never seek the original or an audible
// overlay, and never shift the certified PCM window to another beat.
async function settleFullBeatDecoder(old,upcoming,p,valid){
 await new Promise(resolve=>setTimeout(resolve,120));
 if(!valid()||upcoming.volume!==0||upcoming.paused||old.paused)return false;
 const error=djFullBeatClockError(p,old.currentTime,upcoming.currentTime);
 if(error>.15)return false;
 if(error>.012){
  const target=p.entry+(old.currentTime-p.begin)*p.tempo;
  let buffered=false;
  try{for(let i=0;i<upcoming.buffered.length;i++)
   if(upcoming.buffered.start(i)<=target&&upcoming.buffered.end(i)>=target+.3)buffered=true;
  }catch(_){}
  if(!buffered||target<p.entry||target>p.entry+.55)return false;
  await new Promise(resolve=>{
   let timer;
   const done=()=>{clearTimeout(timer);upcoming.removeEventListener("seeked",done);resolve()};
   upcoming.addEventListener("seeked",done,{once:true});
   timer=setTimeout(done,300);
   upcoming.currentTime=target;
  });
  await new Promise(resolve=>setTimeout(resolve,45));
 }
 return valid()&&!old.paused&&!upcoming.paused&&!upcoming.seeking&&
  djFullBeatClockError(p,old.currentTime,upcoming.currentTime)<=.065;
}
async function beginMix(song,proposed){
 if(proposed?.structuralBeat)return; // The common PCM renderer owns these windows.
 const app=bridge(),old=app?.audio(),id=app?.currentId();
 if(!old||old.paused||mixing||!proposed||app.mixNext()?.id!==song.id||isIOS)return;
 const p=prepared;
 if(!p||p.failed||!p.ready||p.id!==song.id||p.fromId!==id)return;
 const targetEntry=Number.isFinite(proposed.entry)?
  Math.max(0,Math.min(18,proposed.entry)):0;
 // An inaccurate playhead is not an aligned transition: retry prebuffering.
 if(Math.abs((p.naturalEntry||0)-targetEntry)>.10||
    p.audio.seeking||Math.abs(p.audio.currentTime-targetEntry)>.22){
  prepare(song,id,app);return;
 }
 if(old.currentTime>proposed.end-(proposed.kind==="snap"?.25:.55))return;
 mixing=true;stopSnapPrecision();prepared=null;
 const upcoming=p.audio;
 const fade=clamp(Math.min(proposed.fade,proposed.end-old.currentTime-.08),proposed.kind==="snap"?.20:.8,proposed.measuredFullBeat?16:12);
 const act={original:old,fromId:id,upcoming,track:song,entry:proposed.entry,
   subduedRhythmicUnderlay:!!proposed.subduedRhythmicUnderlay,
   drumOnlyUnderlay:!!proposed.drumOnlyUnderlay,
   postMusicalTailUnderlay:!!proposed.postMusicalTailUnderlay,
   nativeTailFullBeat:!!proposed.nativeTailFullBeat,
   outputHeadroom:Number.isFinite(proposed.outputHeadroom)?clamp(proposed.outputHeadroom,0,1):1,
   underlayVolume:proposed.underlayVolume||.24,
  tempo:proposed.tempo||1,kind:proposed.kind,gain:proposed.gain||1,
  softTail:!!proposed.softTailTrim,preserveTail:!!proposed.preserveTail,
  rhythmicUnderlay:!!proposed.rhythmicUnderlay,
  vocalBeatUnderlay:!!proposed.vocalBeatUnderlay,
  vocalEndAt:Number(proposed.vocalEndAt),
  verifiedRhythmicGrid:!!proposed.rhythmicGridJoin,
  vocalVerifiedBeat:!!proposed.vocalVerifiedBeat,
  continuityFallback:!!proposed.continuityFallback,
  measuredFinalImpact:!!proposed.measuredFinalImpact,
  measuredReleaseLeadIn:!!proposed.measuredReleaseLeadIn,
  measuredReleaseHandoff:!!proposed.measuredReleaseHandoff,
  releaseLastMusicalAt:Number(proposed.releaseLastMusicalAt),
  begin:Number(proposed.begin),
  at:0,fade,end:proposed.end,timer:null};
 active=act;
 try{
  // Never seek at the last beat: it would create an audible stall or
  // destroy the measured phase alignment. prepare() has positioned it.
  if(upcoming.seeking||Math.abs(upcoming.currentTime-targetEntry)>.22){
   cancel();return;
  }
  if(active!==act||old.paused||app.currentId()!==id){cancel();return}
  if(act.tempo!==1){
   try{upcoming.preservesPitch=true;upcoming.playbackRate=act.tempo}catch(e){}
  }
  // Wait for the matching beat, or leave both song endings intact.
  const beatWait=desktopBeatStartDelay(proposed,old.currentTime);
  if(beatWait===null){cancel();plan=null;return}
  if(beatWait>.045)
   await new Promise(resolve=>setTimeout(resolve,Math.round(beatWait*1000)));
  if(proposed.measuredFullBeat){
   const deadline=performance.now()+650;
   while(active===act&&!old.paused&&old.currentTime<proposed.begin-.006&&performance.now()<deadline)
    await new Promise(resolve=>setTimeout(resolve,8));
   if(old.currentTime<proposed.begin-.010||old.currentTime>proposed.begin+.065){cancel();plan=null;return}
  }
  if(active!==act||old.paused||app.currentId()!==id||
     old.currentTime>=proposed.end-(proposed.kind==="snap"?.17:
      proposed.measuredPostludeBridge?.35:1.2)){cancel();return}
  // The prepared incoming MP3 starts muted. Establish its real start
  // before scheduling a bass reveal, avoiding WebAudio clock drift.
  await upcoming.play();
  if(active!==act||app.currentId()!==id){cancel();return}
  if(proposed.measuredFullBeat&&!(await settleFullBeatDecoder(old,upcoming,proposed,
     ()=>active===act&&app.currentId()===id))){cancel();plan=null;return}
  // The browser may take >100ms to resolve play(): verify both live
  // MP3 clocks BEFORE lifting the muted preview into the mix.
  const livePhaseError=djBeatPhaseError(
    proposed,old.currentTime,upcoming.currentTime);
  if((proposed.measuredBeatBridge===true||proposed.measuredBeatPlacement===true||
      proposed.rhythmicGridJoin===true||proposed.subduedRhythmicUnderlay===true)&&
     Number.isFinite(livePhaseError)&&
     livePhaseError>Math.min(.13,Number(proposed.beatPeriod)*.25)){
   console.info("[Music Box DJ] Beat allineato in teoria ma decoder fuori fase",
    {errorMs:Math.round(livePhaseError*1000)});
   cancel();plan=null;return;
  }
  if(proposed.measuredFullBeat&&
     djFullBeatClockError(proposed,old.currentTime,upcoming.currentTime)>.075){
   console.info("[Music Box DJ PCM] Avvio fuori finestra: "+Math.round(djFullBeatClockError(proposed,old.currentTime,upcoming.currentTime)*1000)+" ms");
   cancel();plan=null;return;
  }
  act.fade=clamp(Math.min(proposed.fade,proposed.end-old.currentTime-.05),
    proposed.kind==="snap"?.18:.8,proposed.measuredFullBeat?16:12);
  // Play may already have consumed part of the incoming first measure.
  const playedCue=Number.isFinite(proposed.nextBeat)?
    {...proposed,nextBeat:proposed.nextBeat-(upcoming.currentTime-targetEntry)}:
    proposed;
  act.djRevealAt=djImpactBeatPoint(playedCue,act.fade);
  if(!proposed.measuredFullBeat)act.dsp=attachDesktopDsp(upcoming,act.fade,
    ["beat","phrase","snap"].includes(proposed.kind)&&
    (proposed.measuredBeatBridge||proposed.rhythmicGridJoin),act.djRevealAt,
    djSoftRevealReady(proposed,act.fade),!!proposed.drumOnlyUnderlay);
  if(proposed.drumOnlyUnderlay&&!act.dsp){cancel();plan=null;return}
  // Optional genuine Demucs vocal stem (never AI-generated during playback).
  // Decoder drift or missing stem means the already-proven native fallback.
  if(proposed.voiceConfirmedUnderlay&&proposed.vocalBeatUnderlay)
   act.stem=await window.MusicBoxVocalStems?.activate?.(id,proposed,old)||null;
  if(active!==act||old.paused||app.currentId()!==id){cancel();return}
  if(act.stem)console.info("[Music Box DJ] Voce isolata reale sopra la nuova base",
   {from:id,to:song.id,source:"demucs-htdemucs",
    vocalStartsAt:old.currentTime,until:act.vocalEndAt});
  // Emitted only AFTER the second audio has actually started.
  try{window.dispatchEvent(new CustomEvent("musicbox:mix-overlap",{detail:{
   device:"pc",fromId:id,toId:song.id,kind:proposed.kind,
   actualAt:old.currentTime,cueAt:proposed.begin,
   entry:proposed.entry,fade:act.fade,vocalOnlyStem:!!act.stem
  }}))}catch(_){}
  console.info("[Music Box DJ] Sovrapposizione audio avviata",
   {outgoing:id,incoming:song.id,kind:proposed.kind,
    cueAt:Number(proposed.begin.toFixed(2)),actualAt:Number(old.currentTime.toFixed(2)),
    remaining:Number((old.duration-old.currentTime).toFixed(2)),
    entry:proposed.entry,seconds:act.fade.toFixed(2),
    certifiedRelease:!!proposed.liveQuietCertified,
    continuityFallback:!!proposed.continuityFallback});
  if(old.paused){cancel();return}
  act.at=performance.now();
  act.oldAudioAt=old.currentTime;
  act.newAudioAt=upcoming.currentTime;
  function fadeStep(){
   if(active!==act)return;
   // An underlay holds the outgoing MP3 at 100% through its REAL end.
   // Previously the fade clock reached 1 around 80ms before EOF and
   // handoff() paused its last note; the next tick could also misread the
   // native ended pause as a user pause and discard the prepared DJ audio.
   if(old.ended&&(act.nativeTailFullBeat||act.subduedRhythmicUnderlay||act.postMusicalTailUnderlay)){
    handoff();return;
   }
   if(old.paused||app.audio()!==old||app.currentId()!==id||
      app.mixNext?.()?.id!==song.id||
      window.MusicBoxRoom?.isActive()){cancel();return}
   // Never advance a crossfade while the actual MP3 is buffering. A
   // wall-clock ramp could otherwise finish and swap songs during a stall.
   // A short decoder underrun is different from an inaccurate beat.
   // Hold the fade briefly before it has really started; never seek or
   // stop either native song just because one readyState tick dipped.
   if(old.seeking||upcoming.seeking){cancel();plan=null;return}
   if(old.readyState<2||upcoming.readyState<2){
    if(!act.bufferingSince)act.bufferingSince=performance.now();
    if((act.lastProgress||0)<=.12&&
       performance.now()-act.bufferingSince<900&&
       old.currentTime<act.end-.35){
     act.timer=setTimeout(fadeStep,75);
     return;
    }
    console.info("[Music Box DJ] Buffer insufficiente: ritorno al player principale");
    mixFailures.set(id+"|"+song.id,Date.now()+12000);
    cancel();plan=null;return;
   }
   act.bufferingSince=0;
   const time=djAudioClockProgress(
      old.currentTime,act.oldAudioAt,upcoming.currentTime,
      act.newAudioAt,act.tempo,act.fade);
   if(time===null){
    console.info("[Music Box DJ] Orologi audio fuori sincrono: preservo il brano originale");
    mixFailures.set(id+"|"+song.id,Date.now()+12000);
    cancel();plan=null;return;
   }
   // A decoder may stall for less than the broad 720ms continuity gate
   // while both clocks still look plausible. Recheck the actual kick
   // phase until the deliberate final tempo release begins.
   if(time<=.72&&(proposed.measuredBeatBridge===true||
      proposed.measuredBeatPlacement===true||proposed.rhythmicGridJoin===true)){
    const livePhaseError=djBeatPhaseError(proposed,old.currentTime,upcoming.currentTime);
    if(!Number.isFinite(livePhaseError)||
       livePhaseError>Math.min(.13,Number(proposed.beatPeriod)*.25)){
     mixFailures.set(id+"|"+song.id,Date.now()+12000);
     cancel();plan=null;return;
    }
   }
   if(proposed.measuredFullBeat){
    const error=old.currentTime-proposed.begin-(upcoming.currentTime-proposed.entry)/act.tempo;
    act.phaseError=Number.isFinite(act.phaseError)?act.phaseError*.65+error*.35:error;
    if(Math.abs(error)>.15){cancel();plan=null;return;}
    if(Math.abs(act.phaseError)>.075){
     if(!act.phaseCorrectionAt){act.phaseCorrectionAt=performance.now();act.phaseCorrectionError=Math.abs(act.phaseError);}
     if(performance.now()-act.phaseCorrectionAt>600&&
        Math.abs(act.phaseError)>act.phaseCorrectionError-.02){cancel();plan=null;return;}
    }else act.phaseCorrectionAt=0;
   }
   act.lastProgress=time;
   const vol=app.volume();
   // Dedicated curve: the first track stays audible until its last
   // fraction, and the second song enters quietly beneath matching notes.
   let {outGain,inGain}=mixCurve(act.kind,time,act.softTail);
   if(act.preserveTail){
    const late=clamp((time-(act.kind==="snap"?.20:.55))/(act.kind==="snap"?.80:.45),0,1);
    outGain=Math.cos(Math.pow(late,1.35)*Math.PI/2);
    inGain=Math.sin(Math.pow(time,.95)*Math.PI/2);
   }
   // Underlay remains quiet until the very end to limit key clashes.
   if(act.rhythmicUnderlay){
    const lateStart=act.verifiedRhythmicGrid?.42:
      act.vocalVerifiedBeat?.34:.79;
    const late=clamp((time-lateStart)/(1-lateStart),0,1);
    outGain=Math.cos(Math.pow(late,1.35)*Math.PI/2);
    inGain=Math.sin(Math.pow(time,act.verifiedRhythmicGrid?1.18:
      act.vocalVerifiedBeat?1.18:1.85)*Math.PI/2);
   }
   if(act.vocalBeatUnderlay){
    // Audible matched instrumental underneath the first song's full vocal.
    // Only after the last measured sung syllable does the original duck.
    const progress=clamp((old.currentTime-act.vocalEndAt-.16)/
     Math.max(.12,act.end-act.vocalEndAt-.16),0,1);
    if(old.currentTime<=act.vocalEndAt+.16){
     outGain=1;
     inGain=.08+.25*clamp(time/.22,0,1);
    }else{
     outGain=Math.cos(progress*Math.PI/2);
     inGain=.33+.67*Math.sin(progress*Math.PI/2);
    }
   }
   if(act.measuredFinalImpact){
    // Incoming kick on the last outgoing beat at restrained gain;
    // the final note still rings and yields progressively.
    const tail=clamp((time-.25)/.75,0,1);
    const lift=clamp((time-.23)/.77,0,1);
    outGain=Math.cos(Math.pow(tail,1.25)*Math.PI/2);
    inGain=.24*clamp(time/.07,0,1)+.76*Math.pow(lift,1.1);
   }
   if(act.continuityFallback){
    // Avoid cutting a late vocal: the original holds at full volume
    // for 75% of the short overlap, then naturally yields at its end.
    const tail=clamp((time-.75)/.25,0,1);
    const early=clamp(time/.66,0,1);
    const lift=clamp((time-.66)/.34,0,1);
    outGain=Math.cos(tail*Math.PI/2);
    inGain=.17*Math.sin(early*Math.PI/2)+.83*Math.sin(lift*Math.PI/2);
   }
   if(Number.isFinite(act.djRevealAt)){
    // Switch musical focus on the real next kick: recognisable without a
    // fabricated drum, a bad cross-key overlay, or a clipped final vocal.
    ({outGain,inGain}=djImpactEnvelope(time,act.djRevealAt));
   }
   if(act.nativeTailFullBeat){
     outGain=1;inGain=.33*Math.sin(Math.min(1,time*1.5)*Math.PI/2);
     // Common output attenuation preserves the entire outgoing vocal and
     // the ratio of the two arrangements; it is not a compressor or stem.
     outGain*=act.outputHeadroom;inGain*=act.outputHeadroom;
    }
   if(act.subduedRhythmicUnderlay){
     outGain=1;inGain=act.underlayVolume*Math.sin(Math.min(1,time*1.5)*Math.PI/2);
    }
    if(act.postMusicalTailUnderlay){
     // No early stop or duck of the original recording.
     outGain=1;inGain=.78*Math.sin(Math.min(1,time*1.65)*Math.PI/2);
    }
   if(act.measuredReleaseHandoff){
    // The last musical impact is still audible: bring the next actual
    // intro beneath it at <=18%, then reveal the COMPLETE recording
    // promptly after the last measured note, not at encoded MP3 silence.
    // Different tempos never enter the beatmatch clock or playbackRate.
    const early=clamp((old.currentTime-act.begin)/
      Math.max(.35,act.releaseLastMusicalAt-act.begin),0,1);
    const reveal=clamp((old.currentTime-act.releaseLastMusicalAt)/
      Math.max(.6,Math.min(1.0,act.end-act.releaseLastMusicalAt-.3)),0,1);
    outGain=1;
    inGain=old.currentTime<act.releaseLastMusicalAt?
      act.underlayVolume*Math.sin(early*Math.PI/2):
      act.underlayVolume+(1-act.underlayVolume)*Math.sin(reveal*Math.PI/2);
   }
   if(act.measuredReleaseLeadIn){
    // Preserve the outgoing song in full. Expose a gentle, harmonious
    // preview during its measured release, then lift once it has ended.
    outGain=1;
    inGain=measuredReleasePreviewGain(old.currentTime,
      act.begin,act.releaseLastMusicalAt,act.end);
   }
    let stemGain=0;
    if(act.stem){
     const drift=Math.abs(
      act.stem.audio.currentTime+act.stem.stem.start-old.currentTime);
     if(act.stem.audio.paused||act.stem.audio.readyState<2||drift>.20){
      window.MusicBoxVocalStems?.release?.(act.stem);
      act.stem=null;
     }else{
      const voice=window.MusicBoxVocalStems?.levels?.(
       time,old.currentTime-act.oldAudioAt,
       act.vocalEndAt-old.currentTime);
      if(voice){
       outGain=voice.native;
       inGain=Math.max(inGain,voice.backing);
       stemGain=voice.vocals;
      }
     }
    }
    const correction=1+(act.gain-1)*Math.sin(Math.PI*time);
   try{
    // Constant-power headroom for TWO simultaneous MP3s. Prevent an
    // unexpectedly loud summed kick while retaining the measured bass
    // reveal and each user's volume setting. No effect on solo playback.
    const incomingGain=inGain*correction;
    const combinedPower=Math.hypot(outGain,incomingGain,stemGain);
    const headroom=combinedPower>1.06?1.06/combinedPower:1;
    old.volume=clamp(vol*outGain*headroom,0,1);
    upcoming.volume=clamp(vol*incomingGain*headroom,0,1);
    if(act.stem)act.stem.audio.volume=clamp(vol*stemGain*headroom,0,1);
    // Micro-beatmatching massimo ±3%; termina a velocità normale
    // per evitare uno scatto udibile quando subentra il lettore principale.
    if(act.nativeTailFullBeat)
     upcoming.playbackRate=fullBeatFeedbackRate(act.tempo,act.phaseError||0);
    else if(act.tempo!==1)upcoming.playbackRate=matchedTempoRate(act.tempo,time);
   }catch(e){cancel();return}
   if(time>=1){
    if(act.nativeTailFullBeat||act.subduedRhythmicUnderlay||act.postMusicalTailUnderlay){
     // The new MP3 is already running at its quiet preview gain;
     // wait for old.ended rather than cutting its final samples.
     act.timer=setTimeout(fadeStep,45);return;
    }
    handoff();return;
   }
   act.timer=setTimeout(fadeStep,50);
  }
  fadeStep();
 }catch(e){
  // Un browser può bloccare un secondo audio avviato fuori dal gesto
  // dell'utente: non riprovarlo ogni mezzo secondo.
  mixFailures.set(id+"|"+song.id,Date.now()+60000);
  cancel();
  if(proposed?.liveQuietCertified&&app?.currentId?.()===id&&!old.paused)
   quietDirectHandoff(app,old,id,song,proposed.entry||0,"lettore secondario non avviato");
 }
}
// Even when the next MP3 cannot be analyzed (or its intro is unsuitable),
// never wait through *proven digital silence* in the current track.
// Only a fully measured, duration-matched tail is eligible: no guesswork.
// If Safari has a real, decoded next intro and a live audio clock, reserve
// the verified silent-tail mixing window before considering native handoff.
function reserveMobileSilentBridge(p,analysis,lastLyricAt,clipReady,clockReady,now){
 return isIOS&&mobileOverlayEnabled&&!document.hidden&&clipReady&&clockReady&&
  p?.mobileSilentBridge===true&&p?.certifiedSilentBridge===true&&
  Number.isFinite(now)&&Number.isFinite(p.end)&&now<p.end-.30&&
  mobileMixAllowed(p,analysis,lastLyricAt);
}
function certifiedTailSkip(a,duration,now,lastLyricAt){
 if(!a?.confidentTail||!Number.isFinite(a.duration)||
    Math.abs(a.duration-duration)>1.5||
    !Number.isFinite(a.last)||a.last<26||
    duration-a.last<1.65||now<a.last+.25||now>duration-.2)return false;
 if(Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>=a.last-.6)return false;
 const lyric=Number.isFinite(lastLyricAt)?lastLyricAt:a.lastLyricAt;
 if(Number.isFinite(lyric)&&lyric>=a.last-.6)return false;
 return true;
}
// A complete MP3 analysis can prove that the FINAL musical release
// has settled, even when the remaining bytes contain low-level room tone.
// Unlike digital-tail skipping, this also requires trusted vocal evidence:
// never shorten a song just because its last seconds look quiet.
function certifiedSettledTailHandoff(a,duration,now,lastLyricAt){
 const r=a?.dropRelease;
 if(!a||!r||a.durationMismatch||a.protectedEnding===true||
    !Number.isFinite(a.duration)||!Number.isFinite(duration)||
    Math.abs(a.duration-duration)>1.5||
    !Number.isFinite(a.last)||!Number.isFinite(now)||
    duration-a.last<2.5||duration-a.last>12||
    a.last-r.releaseAt<2.35||a.last-r.releaseAt>11.5||
    !Number.isFinite(r.lastImpactAt)||!Number.isFinite(r.releaseAt)||
    r.releaseAt<r.lastImpactAt||
    !Number.isFinite(r.score)||r.score<.76||
    !Number.isFinite(r.quietLevel)||r.quietLevel>.24||
    now<a.last+.14||now>=duration-.24)return false;
 const lastKnown=Number.isFinite(lastLyricAt)?lastLyricAt:a.lastLyricAt;
 const lyricSafe=Number.isFinite(lastKnown)&&
  lastKnown<=r.releaseAt-5;
 const scanSafe=Boolean(a.voiceModel&&
  Number.isFinite(a.voiceScannedEnd)&&
  a.voiceScannedEnd>=a.last-.75&&
  (!Number.isFinite(a.lastVoiceAt)||
    a.lastVoiceAt<=r.releaseAt-3));
 // No source of vocal safety -> do not cut atmospheric, vocal or
 // instrumental endings whose quietness alone might be misleading.
 if(!lyricSafe&&!scanSafe)return false;
 if(Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>r.releaseAt-3)
  return false;
 if(Number.isFinite(lastKnown)&&lastKnown>r.releaseAt-5)
  return false;
 return true;
}
// Desktop-only safety net for verified near-silent real-audio fade-outs.
// Unlike PCM pre-analysis, this observes the currently *playing* stream.
// It NEVER changes the original element's audio routing or connects to
// speakers. It works even if the deep index or second-track analysis failed.
// Media capture may be unavailable or CORS-silent: then simply do nothing.
let liveOutro=null,liveReportFor="",quietHandoffFor="";
function closeLiveOutro(){
 const state=liveOutro;liveOutro=null;
 if(!state)return;
 try{state.source.disconnect()}catch(_){}
 try{state.analyser.disconnect()}catch(_){}
 try{state.ctx.close()?.catch(()=>{})}catch(_){}
}
function sampleLiveOutro(audio){
 // A finished song may be followed by a much longer new one. Disconnect
 // immediately instead of keeping the old MediaStream/AudioContext alive.
 if(liveOutro&&liveOutro.audio!==audio)closeLiveOutro();
 if(isIOS||!audio||audio.paused||
    !Number.isFinite(audio.duration)||audio.duration-audio.currentTime>38)return;
 if(liveOutro?.audio!==audio){
  closeLiveOutro();
  if(typeof audio.captureStream!=="function")return;
  try{
   const stream=audio.captureStream();
   if(!stream.getAudioTracks().length)return;
   const AC=window.AudioContext||window.webkitAudioContext;
   if(!AC)return;
   const ctx=new AC(),source=ctx.createMediaStreamSource(stream);
   const analyser=ctx.createAnalyser();
   analyser.fftSize=2048;
   source.connect(analyser); // No destination: keep native playback untouched.
   liveOutro={audio,ctx,source,analyser,buffer:new Float32Array(2048),
    samples:[],lastAt:-1};
   if(ctx.state==="suspended")ctx.resume().catch(()=>{});
  }catch(_){closeLiveOutro();return}
 }
 const state=liveOutro;
 if(!state||state.ctx.state!=="running"||audio.seeking)return;
 const now=audio.currentTime;
 if(now-state.lastAt<.23)return;
 // A seek or replay invalidates the baseline, but a late 0s outro
 // does not count as music unless the last 18s really contained music.
 if(now<state.lastAt-.3||now-state.lastAt>3)state.samples=[];
 state.lastAt=now;
 try{
  state.analyser.getFloatTimeDomainData(state.buffer);
  let power=0;
  for(let i=0;i<state.buffer.length;i++)power+=state.buffer[i]*state.buffer[i];
  state.samples.push({at:now,rms:Math.sqrt(power/state.buffer.length)});
  if(state.samples.length>115)state.samples.shift();
 }catch(_){}
}
function liveQuietOutroReady(samples,duration,now,lastLyricAt,lastVoiceAt){
 if(!Array.isArray(samples)||!Number.isFinite(duration)||!Number.isFinite(now)||
    duration-now>13.5||duration-now<2.2)return false;
 if(Number.isFinite(lastLyricAt)&&now-lastLyricAt<4.5)return false;
 if(Number.isFinite(lastVoiceAt)&&now-lastVoiceAt<2.5)return false;
 const earlier=samples.filter(p=>p.at>=now-19&&p.at<=now-3.3);
 const recent=samples.filter(p=>p.at>=now-1.25&&p.at<=now+.03);
 if(earlier.length<12||recent.length<4||
    recent.at(-1).at-recent[0].at<.85)return false;
 const values=earlier.map(p=>p.rms).sort((a,b)=>a-b);
 const baseline=values[Math.floor(values.length*.74)];
 if(!Number.isFinite(baseline)||baseline<.001)return false;
 // Real music must have been playing; a CORS-muted capture stream
 // cannot be used as evidence that the song's outro is silent.
 if(earlier.filter(p=>p.rms>=baseline*.55).length<7)return false;
 // Two safe entry points: (a) already-quiet tail, or (b) a measured
 // monotonically declining musical release BEFORE it becomes silent.
 // The old absolute 24% threshold waited until the outgoing audio was
 // effectively gone and left an audible gap on the supplied recordings.
 const quiet=recent.every(p=>p.rms<=baseline*.24)&&
  recent.at(-1).rms<=recent[0].rms*1.35+baseline*.008;
 const average=recent.reduce((sum,p)=>sum+p.rms,0)/recent.length;
 const falling=recent[0].rms>=baseline*.20&&
  average<=baseline*.57&&recent.at(-1).rms<=baseline*.49&&
  recent.at(-1).rms<=recent[0].rms*.72&&
  recent.every(p=>p.rms<=baseline*.73)&&
  recent.slice(1).filter((p,i)=>p.rms>recent[i].rms*1.45+baseline*.035).length===0;
 return quiet||falling;
}
// A planned soft fade may miss its prebuffer window. The live measured
// outro must remain eligible: otherwise the browser waits until the MP3 is
// nearly finished despite having verified a real, already-decaying ending.
// For beat/phrase plans, only downgrade after their cue was MISSED because
// the preview is unavailable. A running beat bridge is never interrupted.
function needsLiveQuietRecovery(p,now,ready){
 if(!p||p.kind==="cut"||p.kind==="soft")return true;
 return ["beat","phrase","fade","rise"].includes(p.kind)&&
   Number.isFinite(p.begin)&&now>=p.begin+.75&&!ready;
}
// A precomputed full-track scan is allowed to certify the actual final
// impact before the stream has decayed into silence. An ordinary volume
// valley, even 12 seconds from the end, never satisfies this certificate.
function certifiedEarlyReleaseReady(a,dur,now,lastLyricAt){
 const release=a?.dropRelease;
 if(!a||!release||a.durationMismatch||a.protectedEnding===true||
    !Number.isFinite(dur)||!Number.isFinite(now)||
    !Number.isFinite(a.duration)||Math.abs(a.duration-dur)>1.5||
    dur-now>16||dur-now<2.2||
    !Number.isFinite(release.releaseAt)||
    !Number.isFinite(release.lastImpactAt)||
    now<release.releaseAt-.1||now>release.releaseAt+6.4||
    release.score<.76||release.quietLevel>.20||
    release.releaseAt<release.lastImpactAt||
    !Number.isFinite(a.last)||a.last-release.releaseAt<2.1||
    a.last-release.releaseAt>12)return false;
 const lyric=Number.isFinite(lastLyricAt)?lastLyricAt:a.lastLyricAt;
 if(Number.isFinite(lyric)&&lyric>release.releaseAt-4.5)return false;
 if(Number.isFinite(a.lastVoiceAt)&&a.lastVoiceAt>release.releaseAt-2.5)return false;
 return true;
}
function tryLiveQuietMix(app,audio,id,next,lastLyricAt,analysis){
 if(isIOS||active||mobileActive||mixing||!next||
    quietHandoffFor===id+"|"+next.id||
    Date.now()<(mixFailures.get(id+"|"+next.id)||0))return false;
 const earlyCertified=certifiedEarlyReleaseReady(analysis,
  audio.duration,audio.currentTime,lastLyricAt);
 if(!earlyCertified&&!liveQuietOutroReady(
   liveOutro?.audio===audio?liveOutro.samples:null,
   audio.duration,audio.currentTime,lastLyricAt,analysis?.lastVoiceAt))return false;
 // The submitted 22:30 recording contains a quiet passage followed by a
 // genuine musical comeback. A live energy drop alone cannot predict the
 // future: only a release measured against the WHOLE MP3 is eligible.
 const durationMatches=Number.isFinite(analysis?.duration)&&
  Math.abs(analysis.duration-audio.duration)<1.5;
 const release=analysis?.dropRelease;
 const futureCertified=durationMatches&&release&&
  Number.isFinite(release.releaseAt)&&
  audio.currentTime>=release.releaseAt-.15&&
  release.score>=.67&&release.quietLevel<=.25&&
  analysis.protectedEnding!==true;
 const tailCertified=durationMatches&&analysis?.confidentTail===true&&
  Number.isFinite(analysis.last)&&
  audio.duration-analysis.last>=1.65&&
  audio.currentTime>=analysis.last-.1;
 if(!futureCertified&&!tailCertified)return false;
 const remaining=audio.duration-audio.currentTime;
 const fade=clamp(Math.min(3.7,remaining-.55),1.5,3.7);
 if(fade<1.7)return false;
 const nextSource=app.mixUrl?.(next)||next?.url;
 const nextAnalysis=nextSource&&(cache.get(String(nextSource))||deepLookup(next));
 if(!nextAnalysis||!hasImmediateMusicalIntro(nextAnalysis)||
    !musicallyCompatibleOverlay(analysis,nextAnalysis,
     {kind:"quiet",begin:audio.currentTime,end:audio.currentTime+fade,fade}))
   return false;
 const verifiedIntro=Number.isFinite(nextAnalysis?.safeIntroAt)&&
   Number.isFinite(nextAnalysis?.duration)&&
   Number.isFinite(prepared?.audio?.duration)&&
   Math.abs(nextAnalysis.duration-prepared.audio.duration)<1.5;
 const entry=verifiedIntro?musicalIntroEntry(nextAnalysis):0;
 const previewMatches=prepared?.id===next.id&&prepared.fromId===id;
 const previewReady=previewMatches&&prepared.ready&&!prepared.failed&&
   !prepared.audio?.error&&prepared.audio?.readyState>=2;
 // The 19:46 recording revealed a real failure: ready could remain true
 // after the preview failed, so the mixer logged "starting" every 350ms
 // without ever entering beginMix. Never claim a mix before it plays.
 // Start the native next track directly if a verified fade is almost over.
 if(!previewReady){
  const previewFailed=previewMatches&&
    (prepared.failed||!!prepared.audio?.error);
  // When the full MP3 proves that its FINAL impact has already passed,
  // a failed second player must not leave several seconds of dead air.
  // Prefer native playback over waiting for an impossible crossfade.
  if((earlyCertified&&previewFailed)||
     (earlyCertified&&audio.currentTime>=release.releaseAt+1.6)||
     (previewFailed&&remaining<=4.5)||remaining<=3.3)
   return quietDirectHandoff(app,audio,id,next,entry,
     previewFailed?"anteprima audio non disponibile":
      earlyCertified?"rilascio musicale conclusivo, anteprima lenta":"anteprima non pronta");
  return false;
 }
 const p={entry,begin:audio.currentTime,end:audio.currentTime+fade+.2,
  fade,tempo:1,gain:1,kind:"quiet",silenceTrim:false,
  liveQuietCertified:true,quietCertified:true};
 beginMix(next,p).catch(error=>{
  mixFailures.set(id+"|"+next.id,Date.now()+60000);
  quietDirectHandoff(app,audio,id,next,entry,
   "errore nell'avvio del secondo lettore");
 });
 return true;
}
let lastIPhoneSlowTick=0,lastIPhoneSlowAudio=null;
let lastIPhoneSlowId="",lastIPhoneSlowNext="";
function tick(){
 if(window.MusicBoxCompositeMix?.active?.()){
  if(!enabled||document.hidden||window.MusicBoxRoom?.isActive())window.MusicBoxCompositeMix.stop();
  else return;
 }
 // iOS suspends/limits JS timers behind the lock screen. Leave the native
 // single HTML audio uninterrupted until Safari restores this page.
 if(isIOS&&document.hidden){
  if(mobileActive)stopMobileMix();
  if(active||prepared||mobileFading)cancel();
  return;
 }
 if(!enabled||window.MusicBoxRoom?.isActive()){
  if(active||prepared||mobileActive||mobileFading)cancel();
  closeLiveOutro();
  return;
 }
 const app=bridge(),audio=app?.audio(),id=app?.currentId();
 // Stop BEFORE mixNext/shuffle analysis, index scans or AudioContext work.
 // Waiting a bounded 1.6s after a seek is preferable to stalling the MP3.
 if(audio&&(audio.seeking||Date.now()<seekRecoveryUntil||audio._mbInitialSeekCleanup||
    (Number.isFinite(audio.duration)&&audio.duration<=.05)||(audio.readyState<2&&!audio.paused))){
  // Range seeks have priority over optional Safari preview decoding.
  if(isIOS&&mobileActive&&!mobileActive.handingOff)stopMobileMix();
  return;
 }
 const next=app?.mixNext();
 refreshNewTrackIndex(app,audio);
 if(id&&naturalEndHandoff.inFlight===id)return;
 // Timeupdate fires much faster than planning needs; never throttle cues
 // within five seconds of their start or the dedicated precision timer.
 if(isIOS&&!mobileActive&&!mixing&&!active&&audio&&!audio.paused&&
    Number.isFinite(audio.duration)&&audio.duration-audio.currentTime>14&&
    (!plan||audio.currentTime<plan.begin-5)){
  const ms=Date.now(),nextId=next?.id||"";
  if(lastIPhoneSlowAudio===audio&&lastIPhoneSlowId===id&&
     lastIPhoneSlowNext===nextId&&ms-lastIPhoneSlowTick<1150)return;
  lastIPhoneSlowTick=ms;lastIPhoneSlowAudio=audio;
  lastIPhoneSlowId=id;lastIPhoneSlowNext=nextId;
 }
 if(isIOS)updateMobileStatus();
 if(mobileActive){
  if(document.hidden){stopMobileMix();return}
  if(mobileActive.handingOff){finishMobileMix(app);return}
  if(!audio||audio!==mobileActive.old||audio.paused||
     mobileActive.ctx.state!=="running"||
     id!==mobileActive.fromId||next?.id!==mobileActive.track.id){
   stopMobileMix();
  }else{
   // A running AudioContext may nevertheless stop advancing on Safari.
   // Detect a stalled preview clock and let the native song finish.
   const audioStep=audio.currentTime-mobileActive.lastAudioTime;
   const clockStep=mobileActive.ctx.currentTime-mobileActive.lastCtxTime;
   if(audioStep>.30&&clockStep<.025){
    stopMobileMix();return;
   }
   mobileActive.lastAudioTime=audio.currentTime;
   mobileActive.lastCtxTime=mobileActive.ctx.currentTime;
   if(mobileActive.vocalBeatUnderlay){
    const vol=app.volume?.()??1;
    const progress=clamp((audio.currentTime-mobileActive.vocalEndAt-.16)/
     Math.max(.12,mobileActive.end-mobileActive.vocalEndAt-.16),0,1);
    try{
     audio.volume=vol*Math.cos(progress*Math.PI/2);
     mobileFadeTrack=id;mobileFading=true;
    }catch(_){}
   }else if(Number.isFinite(mobileActive.djRevealAt)&&mobileActive.vocalSafe){
    const progress=clamp((audio.currentTime-mobileActive.audioStartedAt)/
      Math.max(.5,mobileActive.end-mobileActive.audioStartedAt),0,1);
    const envelope=djImpactEnvelope(progress,mobileActive.djRevealAt);
    try{
     audio.volume=(app.volume?.()??1)*Math.max(.30,envelope.outGain);
     mobileFadeTrack=id;mobileFading=true;
    }catch(_){}
   }else if((mobileActive.strongBeatBridge||mobileActive.snap)&&mobileActive.vocalSafe){
    // Duck the native outgoing beat where supported; Safari may
    // ignore media-element volume, so the incoming gain stays limited.
    const progress=clamp((audio.currentTime-mobileActive.audioStartedAt)/
      Math.max(.5,mobileActive.end-mobileActive.audioStartedAt),0,1);
    try{
     audio.volume=(app.volume?.()??1)*(1-(mobileActive.snap?.38:.65)*progress);
     mobileFadeTrack=id;mobileFading=true;
    }catch(_){}
   }
   // The .40 second early switch clipped the final audible kick or vocal.
   if(audio.currentTime>=mobileActive.end-.04&&
      (!mobileActive.nativeTailFullBeat||audio.ended))handoffMobileMix(app);
   return;
  }
 }
 if(active?.handingOff){
  if(id===active.track.id)return;
  cancel();return;
 }
 if(isIOS&&audio&&boundAudio!==audio){
  boundAudio=audio;
  const attached=audio;
  audio.addEventListener("timeupdate",()=>{
   if(boundAudio!==attached)return;
   try{tick()}catch(e){}
  });
 }
 // Do not run music analysis while iOS is seeking/buffering.
 // Natural EOF is also paused. Claim an owned live handoff BEFORE the
 // ordinary paused-player cleanup can destroy its already-heard intro.
 if(claimLiveTransitionEOF(app,audio,id))return;
 if(isIOS&&audio&&(audio.seeking||audio.readyState<2)){
  if(mobileActive)stopMobileMix();
  return;
 }
 if(!audio||!id||audio.paused||!next||!Number.isFinite(audio.duration)||audio.duration<26){
  if(active||prepared||mobileFading)cancel();
  if(!audio||audio!==liveOutro?.audio)closeLiveOutro();
  return;
 }
 if(!isIOS)sampleLiveOutro(audio);
 if(active&&(active.original!==audio||active.fromId!==id||active.track.id!==next.id)){
  cancel();
 }
 if(mixing){stopSnapPrecision();return}
 const nowTrack=app.allTracks()?.find(t=>t.id===id);
 const sourceOf=track=>track?String(app.mixUrl?.(track)||track.url||""):"";
 const ste=steMixEnabled(app);
 const fromSource=ste?sourceOf(nowTrack):"",nextSource=sourceOf(next);
 const currentSourceMismatch=()=>/^blob:/i.test(fromSource)?
  String(audio.currentSrc||audio.src||"")!==fromSource:
  app.mixSourceMatches?.(id,audio)===false;
 if(plannedFor===next.id&&plannedSources&&(ste||plannedSources.ste)&&
    (plannedSources.ste!==ste||plannedSources.from!==fromSource||plannedSources.to!==nextSource)){
  cancel();plannedFor="";plan=null;
  planEpoch++;planRetryAt=0;planRetryCount=0;lastPlanMissing=false;
 }
 // If the app swapped source while the old master keeps playing, mixing
 // plans for the new file cannot safely drive the current audio element.
 if(ste&&currentSourceMismatch()){
  if(plan||prepared){cancel();plannedFor="";plan=null;planEpoch++}
  return;
 }
 if(previousId!==id){
  cancel();previousId=id;plannedFor="";plan=null;
  planEpoch++;planRetryAt=0;planRetryCount=0;lastPlanMissing=false;
   shuffleGeneration++;shuffleBusy=false;
   shuffleRunFor="";shuffleRetryAt=0;shuffleAttempts=0;quietHandoffFor="";
   shuffleLastLyricFor="";shuffleLastLyric=null;
 }
 // Retry a missing audio analysis; never fabricate musical proof.
 if(plannedFor===next.id&&!plan&&lastPlanMissing&&planRetryCount<4&&
    Date.now()>=planRetryAt&&audio.duration-audio.currentTime>12)
  plannedFor="";
 if(plannedFor!==next.id){
  cancel();plannedFor=next.id;plannedSources={ste,from:fromSource,to:nextSource};
  const epoch=++planEpoch;
  planRetryCount++;
  planRetryAt=Date.now()+Math.min(24000,9000+planRetryCount*3000);
  lastPlanMissing=true;
  const fromId=id,target=next.id,duration=audio.duration;
  let a=null,b=null;
  const update=()=>{
   if(!enabled||epoch!==planEpoch||previousId!==fromId||
      plannedFor!==target||app.currentId()!==fromId||
      app.mixNext()?.id!==target||mixing||
      ste!==steMixEnabled(app)||
      (ste&&(sourceOf(nowTrack)!==fromSource||sourceOf(next)!==nextSource||
       currentSourceMismatch())))return;
   const lyricA=app.mixLyricCues?.(fromId),lyricB=app.mixLyricCues?.(target);
   const currentAnalysis=a?{...a,mixPosition:audio.currentTime,
    ...(lyricA?{lastLyricAt:Math.max(Number(a.lastLyricAt)||0,Number(lyricA.last)||0),lyricStarts:lyricA.starts||[]}:{} )}:a;
   const nextAnalysis=b&&lyricB?{...b,firstLyricAt:Math.min(Number.isFinite(b.firstLyricAt)?b.firstLyricAt:Infinity,Number.isFinite(lyricB.first)?lyricB.first:Infinity)}:b;
   plan=playbackTransition(currentAnalysis,nextAnalysis,audio.duration);
   lastPlanMissing=!(a&&b);
   // The final cue may arrive after buffering. Reuse the existing decoder.
   if(!isIOS&&prepared?.id===target&&prepared.fromId===fromId&&
      !prepared.failed)prepare(next,fromId,app);
   updateDetails(a,b);
  };
  // Preload the next track even if beat analysis cannot certify a mix.
  // A speculative fade before ANY outgoing analysis may hide a
  // real final beat. Prebuffer the next MP3 separately, but never
  // play an uncertified overlap.
  plan=null;
  const now=nowTrack;
  // A seek near the next transition must not wait for IndexedDB or a
  // full MP3 decode; that used to miss the complete mixing window.
  // update() still enforces every musical, lyric and vocal safety gate.
  a=alreadyMeasuredAnalysis(now,app);
  b=alreadyMeasuredAnalysis(next,app);
  if(a||b)update();
  // Safari decodes one song at a time: get the next intro ready first.
  // Do not wait for the entire current track before preparing the next.
  if(isIOS){
   // Fast-path: an indexed analysis is enough to choose the cue now;
   // regenerate the short preview in parallel, without delaying planning.
   cachedMobileAnalysis(next).then(value=>{
    if(value){b=value;update()}
   }).catch(()=>{});
   cachedMobileAnalysis(now).then(value=>{
    if(value){a=value;update()}
   }).catch(()=>{});
   // DO NOT launch full MP3 decoding at song selection time. We obtain
   // indexed cues without touching the native Safari audio pipeline.
   // Any optional short overlay is prepared only in the final 75s below.
  }else{
   decode(now).then(value=>{a=value;update()}).catch(()=>{});
   decode(next).then(value=>{b=value;update()}).catch(()=>{});
  }
 }
 // Newly fetched karaoke timing can certify a formerly unknown vocal outro.
 const lyricForSearch=app.mixLyricCues?.(id)?.last;
 if(shuffleLastLyricFor!==id){
  shuffleLastLyricFor=id;
  shuffleLastLyric=Number.isFinite(lyricForSearch)?lyricForSearch:null;
 }else if(Number.isFinite(lyricForSearch)&&lyricForSearch!==shuffleLastLyric){
  shuffleLastLyric=lyricForSearch;
  rearmShuffleAfterVocalScan(id);
 }
 // Don't allow shuffle candidate downloads to monopolize Safari's
 // single decoder while the next track has not been prepared for the mix.
 const canReorder=!isIOS||
   (!!deepLookup(nowTrack)&&audio.duration-audio.currentTime>52&&
    mobileDJMayWork());
 if(canReorder&&audio.duration-audio.currentTime>(isIOS?60:25))
  maybeReorderShuffle(app,audio,id);
 // A single late decoded preview is optional. The current song must be
 // buffering safely and a musically compatible cue must already exist.
 const nowUrl=nowTrack&&(app.mixUrl?.(nowTrack)||nowTrack.url);
 const nowInfo=nowTrack&&
  (cache.get(String(nowUrl))||deepLookup(nowTrack));
 if(plan&&window.MusicBoxCompositeMix?.supports?.(plan)&&!document.hidden&&!offlineTransferPriority&&!app.offlineBusy?.()&&
    (!isIOS||mobileOverlayEnabled)&&audio.currentTime>=plan.begin-32&&audio.currentTime<plan.end){
  const mixContext=app.mixRunningContext?.();
  if(mixContext?.state==="running"){
   window.MusicBoxCompositeMix.prepare(plan,mixContext).catch(()=>{});
   if(audio.currentTime>=plan.begin-5&&
      window.MusicBoxCompositeMix.tryStart(plan,audio,app,next.id,mixContext))return;
  }
 }
 // This class may only use the already-prepared native incoming element.
 // An unavailable decoder/adoption falls back to ordinary EOF, never a
 // generic attenuated preview or the rejected common-PCM splice.
 if(plan?.nativeCleanTail){
  if(!document.hidden&&!offlineTransferPriority&&!app.offlineBusy?.()){
   if(audio.currentTime>=plan.begin-28)prepare(next,id,app);
   beginNativeCleanTail(app,audio,next,plan);
  }
  return;
 }
 // An interior cut is valid only through its certified common render.
 // Asset/clock failure keeps the original song playing through its end.
 if(plan?.structuralBeat){
  if(audio.currentTime>plan.begin+.05){
   // Try a later certified alternative after a missed/declined window.
   // The next planning pass carries the actual current playhead.
   plan=null;plannedFor="";planEpoch++;
  }
  return;
 }
 // The common descriptor is permission for that measured buffer only.
 // If preparation/clock validation failed, Safari must not fall through
 // to an unattenuated native overlap that still needs shared headroom.
 if(isIOS&&plan?.measuredFullBeat&&plan.composite&&
    window.MusicBoxCompositeMix?.supports?.(plan)&&
    !(Number(plan.outputHeadroom)>=.999))return;
 if(isIOS&&mobileOverlayEnabled&&plan&&
    // Offline decoding can prepare the next MP3 even while WebAudio is
    // temporarily suspended. Only actual playback needs the running clock.
    mobileMixAllowed(plan,nowInfo,app.mixLyricCues?.(id)?.last)&&
    mobileClipWindow(audio)&&
    !mobileIntroClips.has(String(nextSource))&&!pending.has(String(nextSource)))
   decode(next,true).catch(()=>{});
 if(isIOS&&plan?.measuredFullBeat&&Math.abs(plan.tempo-1)>.002&&
    mobileDJMayWork()&&mobileClipWindow(audio)){
  const clip=mobileIntroClips.get(String(nextSource));
  if(clip&&!window.MusicBoxStretch?.get?.(clip,plan))
   window.MusicBoxStretch?.prepare?.(clip,plan).catch(()=>{});
 }
 // A soft transition needs the next MP3 buffered before the fade.
 // A missing/incompatible musical plan must not leave a 3-5s silent tail.
 // Preload just one future track on desktop; leave iPhone unchanged.
 if(!isIOS&&(plan===null||plan.kind==="cut")&&
    audio.duration-audio.currentTime<=45&&
    audio.duration-audio.currentTime>2.2&&
    Date.now()>(mixFailures.get(id+"|"+next.id)||0)&&
    (!prepared||prepared.id!==next.id||prepared.fromId!==id))
  prepare(next,id,app);
 const mixReady=Boolean(prepared?.ready&&!prepared?.failed&&
  prepared?.audio?.readyState>=2&&prepared.id===next.id&&prepared.fromId===id);
 // A full-track musical-release certificate beats a cue scheduled in
 // the almost-silent tail. A genuine beat already imminent keeps priority.
 const currentSong=app.allTracks?.()?.find(t=>t.id===id);
 const currentSource=currentSong&&(app.mixUrl?.(currentSong)||currentSong.url);
 const measuredEnding=currentSource&&
   (cache.get(String(currentSource))||deepLookup(currentSong));
 const finalLyric=app.mixLyricCues?.(id)?.last;
 // A decoded MP3 can have seconds of PROVEN digital silence at the end.
 // Previously this shortcut only ran inside "if(!plan)", so a stalled or
 // unplayable iPhone cue could keep Safari in silence until onended.
 // Do not interrupt an audible overlap already underway. On desktop a
 // prebuffered silent fade retains its short chance to start naturally.
 const mobileCueReady=reserveMobileSilentBridge(plan,measuredEnding,finalLyric,
   mobileIntroClips.has(String(nextSource)),
   app.mixRunningContext?.()?.state==="running",audio.currentTime);
 // Without a certified beat, do not hold a prebuffered next song through
 // 3-12 seconds of VERIFIED low-level postlude after the final vocal-free
 // musical event. This is a direct handoff, NOT an invented beat match.
 if(!isIOS&&!active&&!mixing&&!mobileActive&&
    (!plan||plan.kind==="cut"||
      (Number.isFinite(plan.begin)&&
       plan.begin>Number(measuredEnding?.last)+.35))&&
    certifiedSettledTailHandoff(measuredEnding,audio.duration,
      audio.currentTime,finalLyric)){
  const nextInfo=cache.get(String(nextSource))||deepLookup(next);
  const entry=musicalIntroEntry(nextInfo);
  if(quietDirectHandoff(app,audio,id,next,entry,
      "ultimo evento musicale concluso e voce verificata: coda debole abbreviata"))
   return;
 }
 const silentFadeReady=mobileCueReady||(!isIOS&&
   plan?.certifiedSilentBridge===true&&prepared?.ready&&!prepared?.failed&&
   audio.currentTime<=plan.end+.08);
 if(!active&&!mobileActive&&!mixing&&!silentFadeReady&&
    certifiedTailSkip(measuredEnding,audio.duration,
      audio.currentTime,finalLyric)){
   const nextInfo=cache.get(String(nextSource))||deepLookup(next);
   const entry=musicalIntroEntry(nextInfo);
   // Prefer the already-buffered next audio to a fresh MP3 download;
   // preserve the entire original music until the verified silent tail.
   if(!isIOS&&naturalEndHandoff(true))return;
   if(quietDirectHandoff(app,audio,id,next,entry,
      "coda digitale misurata: nessun mix in corso"))return;
 }
 const earlyRelease=certifiedEarlyReleaseReady(measuredEnding,
  audio.duration,audio.currentTime,finalLyric);
 const plannedLate=earlyRelease&&!plan?.measuredReleaseLeadIn&&
  (!plan||plan.kind==="cut"||
   !Number.isFinite(plan.begin)||plan.begin>audio.currentTime+1.2);
 if(needsLiveQuietRecovery(plan,audio.currentTime,mixReady)||plannedLate){
  if(tryLiveQuietMix(app,audio,id,next,finalLyric,measuredEnding))return;
 }
  if(!plan){
  const currentTrack=app.allTracks?.()?.find(t=>t.id===id);
  const url=currentTrack&&(app.mixUrl?.(currentTrack)||currentTrack.url);
  const analysis=url&&(cache.get(String(url))||deepLookup(currentTrack));
  const lastLyric=app.mixLyricCues?.(id)?.last;
  if(certifiedTailSkip(analysis,audio.duration,audio.currentTime,lastLyric)){
   const nextInfo=cache.get(String(nextSource))||deepLookup(next);
   const entry=musicalIntroEntry(nextInfo);
   const target=next.id;
   cancel();plannedFor=target;plan=null;
   Promise.resolve(app.mixHandoff(target,entry)).catch(()=>{});
   return;
  }
  resetMobileFade();return;
 }
 // Karaoke may load after the audio analysis. Cancel a now unsafe cue.
 const lastKnownLyric=app.mixLyricCues?.(id)?.last;
 // A karaoke cue can arrive AFTER analysis. Never skip a newly
 // discovered final phrase, even if it precedes a 20-second quiet gap.
 if(!mixing&&plan.outroGapStart&&Number.isFinite(lastKnownLyric)&&
    lastKnownLyric>=plan.outroGapStart-3.5){
  dropPrepared();plan=null;resetMobileFade();return;
 }
 // A late timed karaoke line can invalidate a previously planned
 // postlude. Never assume missing vocal metadata means the outro is silent.
 if(!mixing&&plan.postMusicalTailUnderlay===true&&
    Number.isFinite(lastKnownLyric)&&lastKnownLyric>plan.begin-5){
  dropPrepared();plan=null;resetMobileFade();return;
 }
 const verifiedVocalBeat=Boolean(plan.vocalBeatUnderlay===true&&
   plan.earlyBeatJoin===true&&Number.isFinite(lastKnownLyric)&&
   lastKnownLyric<=plan.end-2.5&&
   Number.isFinite(plan.vocalEndAt)&&
   plan.vocalEndAt<=plan.end-.055);
 const verifiedQuietLyricExit=Boolean(plan.verifiedDecayAfterLyrics&&
    plan.quietCertified&&plan.kind==="soft"&&
    Number.isFinite(plan.decayReleaseAt)&&
    lastKnownLyric<=plan.decayReleaseAt+.5&&
    plan.begin>=lastKnownLyric+4);
 if(!mixing&&Number.isFinite(lastKnownLyric)&&!plan.subduedRhythmicUnderlay&&!plan.postMusicalTailUnderlay&&
    plan.begin<lastKnownLyric+6&&audio.duration-lastKnownLyric<16&&
    !verifiedQuietLyricExit&&!verifiedVocalBeat){
  if(plan.silenceTrim)plan={...plan,begin:plan.end,fade:0,kind:"cut"};
  else {dropPrepared();plan=null;resetMobileFade();return}
 }
 // iOS foreground: fade the confirmed tail without opening another player.
 // This is a single-stream smart handoff, not overlapping two audio sources.
 if(isIOS){
  const trimOk=Boolean(plan.silenceTrim&&plan.trailing>=1.65);
  const mobileEnd=plan.end;
  const fadeAt=Math.max(mobileEnd-.35,plan.safeOutroAt??mobileEnd);
  if(trimOk&&Number.isFinite(plan.safeOutroAt)&&!document.hidden&&
     audio.currentTime>=fadeAt&&audio.currentTime<mobileEnd){
   const volume=app.volume?.()??1;
   const fraction=clamp((mobileEnd-audio.currentTime)/.35,.15,1);
   try{audio.volume=volume*fraction;mobileFadeTrack=id;mobileFading=true}catch(e){}
  }else if(mobileFading)resetMobileFade();
 }
 armSnapPrecision(audio,id);
 // Inizia il buffer prima del punto di mix: mai aspettare la battuta finale
 // per scaricare i metadati del prossimo MP3.
 // Prebuffer early on PC: waiting until 12s before the boundary could
  // leave the next MP3 at readyState 0, so the crossfade never started.
  const preloadAt=isIOS?Math.min(plan.begin-12,Math.max(0,audio.duration-25)):
    Math.max(0,Math.min(plan.begin-28,audio.duration-45));
 const blockedUntil=mixFailures.get(id+"|"+next.id)||0;
 const previewAllowed=Date.now()>blockedUntil;
 if(previewAllowed&&!isIOS&&plan.kind!=="cut"&&audio.currentTime>=Math.max(0,preloadAt) &&
    (!prepared||prepared.id!==next.id||prepared.fromId!==id||
      (prepared.failed&&Date.now()-(prepared.failedAt||0)>=11000)))
   prepare(next,id,app);
  // Only desktop, only trusted isolated vocal evidence. The extra short
  // audio is optional: the regular intro/last vocal remains protected.
  if(previewAllowed&&!isIOS&&plan.voiceConfirmedUnderlay&&
     plan.vocalBeatUnderlay&&audio.currentTime>=Math.max(0,preloadAt))
   window.MusicBoxVocalStems?.prepare?.(
    id,deepLookup(currentSong)||measuredEnding,plan);
 // If the crossfade couldn't start (not enough buffering or suspended
 // iPhone WebAudio), hand off shortly AFTER a verified long quiet pause
 // begins. Do not leave the listener in silence for 20 more seconds.
 // If the preview is playing, mobileActive / active protects its handoff.
 const gapFallback=Number.isFinite(plan.outroGapStart)&&
  audio.currentTime>=plan.outroGapStart+.75;
 const ordinaryFallback=(plan.silenceTrim||plan.kind==="soft")&&
  audio.currentTime>=plan.end+.08;
 if((gapFallback||ordinaryFallback)&&!active&&!mobileActive&&!mixing){
  const target=next.id,entry=plan.entry;
  cancel();plannedFor=target;plan=null;
  // Su iPhone un solo audio alla volta preserva i controlli nella
  // schermata di blocco; dove possibile elimina comunque la coda muta.
  Promise.resolve(app.mixHandoff(target,entry)).catch(()=>{});
  return;
 }
 if(isIOS&&!document.hidden&&!mobileActive&&
    audio.currentTime>=plan.begin&&
    audio.currentTime<plan.end-(plan.kind==="snap"?.26:
      plan.mobileSilentBridge?.25:1.25)&&
    mobileMixAllowed(plan,measuredEnding,lastKnownLyric))
  startMobileMix(next,plan,app,audio);
 if(previewAllowed&&!isIOS&&plan.kind!=="cut"&&prepared?.ready && audio.currentTime>=plan.begin &&
    audio.currentTime<plan.end-(plan.kind==="snap"?.25:.55)){
  beginMix(next,plan).catch(()=>cancel());
 }
}

function paintWave(id,bars){
 const element=$(id);
 if(!element)return;
 if(!Array.isArray(bars)||!bars.length){element.replaceChildren();return}
 const fragment=document.createDocumentFragment();
 for(const value of bars){
  const bar=document.createElement("span");
  bar.className="mix-wave-bar";
  bar.style.height=Math.round(4+26*Math.pow(clamp(value,0,1),.6))+"px";
  fragment.appendChild(bar);
 }
 element.replaceChildren(fragment);
}
function updateDetails(a,b){
 paintWave("mixWaveOut",a?.outroWave);
 paintWave("mixWaveIn",b?.introWave);
 const el=$("mixDetail");if(!el)return;
 if(!a&&!b){
  el.textContent="Analisi automatica dei brani quando la musica è in riproduzione.";
  return;
 }
 const fmt=(obj)=>obj?
  [(Number.isFinite(obj.bpm)?obj.bpm+" BPM":"BPM non disponibili"),
    (obj.camelot?.code?"Camelot "+obj.camelot.code+" (stima)":keyGuess(obj.chroma))||"tonalità da verificare"].join(" · "):
  "analisi non disponibile";
 const description=plan?.neutralAmbientUnderlay?
   " · ingresso continuo filtrato e prudente, senza beatmatch e senza tagliare il finale":
   plan?.measuredWindowUnderlay?
   " · ingresso anticipato su finestra ritmica misurata":
   plan?.measuredReleaseLeadIn?
   " · intro anticipata nel rilascio musicale misurato, originale integro (non beatmatch)":
   plan?.postMusicalTailUnderlay?
    " · finale musicale concluso: la nuova intro entra nella coda debole":
   plan?.subduedRhythmicUnderlay?
   " · ritmo anticipato a basso volume, finale originale integro (non beatmatch certificato)":
   plan?.metricalRhythmic?
   " · raccordo sulle battute con colpi condivisi, distinto dal beatmatch completo":
   plan?.measuredFullBeat?
   " · beatmatch su più battute verificato sul PCM completo":
   plan?.measuredBeatBridge?
   plan.kind==="snap"?" · stacco corto sulla battuta, senza aspettare silenzi":
   " · beat reali compatibili: mix anticipato":
   plan?.instrumentalBeatBridge?
   " · beat finale e iniziale compatibili: mix anticipato senza silenzio":
   plan?.lateInstrumentalBreak?
   " · pausa lunga prima dell'ultimo strumentale: passaggio protetto":
   plan?.strongBeatBridge?
   " · beat finale e iniziale compatibili: sovrapposizione anche senza silenzio"+
   (Number.isFinite(plan.grooveScore)?" · ritmo "+Math.round(plan.grooveScore*100)+"%":""):
   Number.isFinite(plan?.outroGapStart)?
   " · pausa finale lunga riconosciuta: entrata prima del silenzio":
   plan?.continuityFallback?
   " · raccordo continuo, senza beatmatch certificato":
   plan?.softTailTrim?
   " · finale molto debole abbreviato: "+plan.trailing.toFixed(1)+" s":
   plan?.measuredFinalImpact?" · ingresso SUL COLPO FINALE misurato, non beatmatch armonico":
   plan?.measuredPostludeBridge?" · finale concluso: raccordo su coda debole, non beatmatch":
   plan?.mobileSilentBridge?" · coda digitale muta: ingresso breve senza tagliare note":
   plan?.silenceTrim?" · finale muto eliminato: "+plan.trailing.toFixed(1)+" s":"";
 const vocal=a?.voiceModel?(Number.isFinite(a.lastVoiceAt)?
  " · voce rilevata fino a "+a.lastVoiceAt.toFixed(1)+" s":
  " · analisi vocale IA eseguita"):"";
 const boundary=a&&b?similarNotes(a,b):null;
 const harmonic=boundary?(boundary.score===null?
  " · note al confine non distinguibili":
  " · note finale/inizio "+Math.round(boundary.score*100)+"%"+
    (boundary.matches?" (compatibili)":" (non compatibili)")):"";
 const transitionName=plan?.kind==="phrase"?"ponte armonico":
   plan?.kind==="beat"?"mix a tempo":(plan?.kind||"auto");
 el.textContent="Ora: "+fmt(a)+"  |  Dopo: "+fmt(b)+description+vocal+harmonic+
   (plan?.kind==="cut"?" · passaggio diretto (niente sovrapposizione)":
     plan?" · "+transitionName+" "+plan.fade.toFixed(1)+" s":
     " · passaggio normale, senza mix forzato");
}
function updateMobileStatus(){
 if(!isIOS)return;
 const el=$("mixIphoneStatus");
 if(!el||$("mixPanel")?.hidden)return;
 const app=bridge(),next=app?.mixNext?.(),audio=app?.audio?.();
 const url=next&&(app.mixUrl?.(next)||next.url);
 const clip=url&&mobileIntroClips.has(String(url));
 const context=app?.mixRunningContext?.();
 let status;
 if(!enabled||!mobileOverlayEnabled)status="Mix su iPhone disattivato.";
 else if(offlineTransferPriority)status="Priorità ai download offline: il mix riprende dopo.";
 else if(!deepIndex)status="Indice musicale in caricamento: il lettore normale continua.";
 else if(document.hidden)status="Schermo bloccato: riproduzione normale protetta.";
 else if(mobileActive?.handingOff)status="Mix eseguito: passo al lettore normale.";
 else if(mobileActive)status="Transizione in corso: introduzione sovrapposta.";
 else if(!audio||audio.paused)status="Avvia una canzone per preparare il mix.";
 else if(!next)status="Nessun prossimo brano nella coda.";
 else if(!context)status="Audio mix non attivo: tocca Play o un comando nell'app con schermo acceso.";
 else if(!plan||plan.kind==="cut")status=
  "Nessun mix sicuro per questa coppia: passaggio normale, senza tagliare la canzone.";
 else if(!mobileMixAllowed(plan,
   app?.allTracks?.()?.find(t=>t.id===app.currentId?.())&&
    (cache.get(String(app.mixUrl?.(app.allTracks().find(t=>t.id===app.currentId()))))||
     deepLookup(app.allTracks().find(t=>t.id===app.currentId()))),
   app?.mixLyricCues?.(app.currentId?.())?.last))
  status="Finale non adatto a una sovrapposizione: passaggio normale protetto.";
 else if(!clip&&mobileClipFailure?.source===String(url))status=
  "Intro non pronta: "+mobileClipFailure.reason+". La musica normale continua.";
 else if(!clip)status="Preparo l'intro del prossimo brano senza fermare la canzone.";
 else if(mobileMixLastBlocker&&Date.now()-mobileMixLastStartedAt>1800&&
    Number.isFinite(plan?.begin)&&audio.currentTime>=plan.begin-.5&&
    audio.currentTime<plan.end+.6)
  status="Mix non avviato: "+mobileMixLastBlocker;
 else if(plan.mobileSilentBridge)
  status="Finale muto verificato: preparo un ingresso breve senza tagliare note.";
 else if(plan.neutralAmbientUnderlay)
  status="Intro filtrata a basso volume: finale originale integro (non beatmatch).";
 else if(plan.pulseUnderlay)
  status="Pulsazioni allineate: preparo un breve raccordo ritmico a volume ridotto.";
 else if(plan.kind==="snap"&&plan.measuredBeatBridge)
  status="Beat compatibili misurati: anteprima ritmica breve e prudente, se Safari la consente.";
 else if(!plan.quietCertified||!["beat","soft","fade","rise"].includes(plan.kind))
  status="Finale non sicuro per una sovrapposizione su iPhone: passaggio normale.";
 else status="Introduzione pronta · "+(plan.kind==="beat"?"mix ritmico":"sfumatura")+
   " previsto a "+Math.max(0,Math.round(plan.begin))+" s.";
 if(el.textContent!==status)el.textContent=status;
}
function draw(){
 loadDspScope();
 const row=$("mixIphoneRow"),toggle=$("mixIphoneToggle");
 if(row)row.hidden=!isIOS;
 if(toggle){
  toggle.textContent=mobileOverlayEnabled?"Attivo":"Spento";
  toggle.setAttribute("aria-pressed",String(mobileOverlayEnabled));
 }
 const btn=$("btnMixIntelligente");
 if(btn){
  btn.setAttribute("aria-pressed",String(enabled));
  const label=btn.querySelector(".voce-testo");
  if(label)label.innerHTML=(enabled?"Mix intelligente: attivo":"Mix intelligente: spento")+
   (isIOS?
    " <small>iPhone: mix a schermo acceso se supportato · ripiego normale al blocco</small>":
    " <small>Automix automatico: mixa solo quando i brani sono compatibili</small>");
 }
 const styleEl=$("mixStyle");
 if(styleEl&&styleEl.value!==style)styleEl.value=style;
 const secs=$("mixSeconds");
 if(secs){
  if(Number(secs.value)!==mixSeconds)secs.value=String(mixSeconds);
  secs.disabled=style==="auto";
  secs.title=style==="auto"?"Automix sceglie da solo la durata per ogni coppia di brani":"Durata manuale della transizione";
 }
 const value=$("mixSecondsValue");if(value)value.textContent=mixSeconds+" s";
 if($("mixDspEffect"))$("mixDspEffect").value=dspMode;
 if($("mixDspStrength"))$("mixDspStrength").value=String(dspStrength);
 if($("mixDspStrengthValue"))$("mixDspStrengthValue").textContent=dspStrength+"%";
 for(const [id,val] of [["mixDspBass",dspBass],["mixDspMid",dspMid],["mixDspTreble",dspTreble]]){
  if($(id))$(id).value=String(val);
  if($(id+"Value"))$(id+"Value").textContent=(val>0?"+":"")+val+" dB";
 }
 if($("mixPresetScope"))$("mixPresetScope").textContent=
  "Salvato per "+String(dspScope.split("|")[1]||"libreria")+" su questo dispositivo.";
 const note=$("mixDeviceNote");
 if(note)note.textContent=isIOS?
   "Su iPhone, a schermo acceso, mixa anche beat finali e iniziali compatibili quando l'assenza di voce è verificata; riconosce inoltre i finali silenziosi. Safari può limitare le sovrapposizioni: a schermo bloccato riproduzione normale protetta.":
   "Analizza BPM, note e chiusura musicale. Quando il modello vocale IA è disponibile, controlla canto e parlato prima del taglio; i casi incerti non vengono forzati.";
 const activeLabel=$("mixToggleLabel");
 if(activeLabel)activeLabel.textContent=enabled?"Attivo":"Disattivato";
 const directToggle=$("mixToggle");
 if(directToggle){
  directToggle.setAttribute("aria-pressed",String(enabled));
  directToggle.setAttribute("aria-label",enabled?
   "Disattiva Mix intelligente":"Attiva Mix intelligente");
  directToggle.style.background=enabled?"#208f73":"#4c5468";
 }
 // Draw on every open, also after backgrounding Safari.
 const panelStatus=$("mixIphoneStatus");
 if(!enabled&&panelStatus)panelStatus.textContent="Mix intelligente disattivato.";
 updateMobileStatus();
}
let smartSuggested=[],smartRun=0,shuffleRunFor="";
// The shuffle picker is continuously re-armed for EACH outgoing song.
// Inspect the measured metadata from the whole eligible library, rather
// than treating the first ten randomly picked songs as the only options.
// It never downloads the whole catalog and never changes a manual queue.
async function intelligentShuffle(app,audio,fromId){
 const runGeneration=typeof shuffleGeneration==="number"?shuffleGeneration:null;
 if(!enabled||window.MusicBoxRoom?.isActive()||
    !app.mixShuffleCandidates||!app.mixSelectShuffle)return {retry:false};
 const sequence=app.mixShuffleCandidates();
 const pool=app.mixShufflePool?.()||sequence;
 if(!sequence.length||pool.length<2)return {retry:false};
 const initialFirst=sequence[0].id,from=app.allTracks()?.find(t=>t.id===fromId);
 if(!from)return {retry:false};
 const fromInfo=await decode(from);
 if(!fromInfo||!enabled||app.currentId()!==fromId)return {retry:app.currentId()===fromId};
 const lastLyric=app.mixLyricCues?.(fromId)?.last;
 const old={...fromInfo,mixPosition:Number.isFinite(audio.currentTime)?audio.currentTime:0,
  ...(Number.isFinite(lastLyric)?{lastLyricAt:Math.max(Number(fromInfo.lastLyricAt)||0,lastLyric)}:{})};
 const source=t=>String(app.mixUrl?.(t)||t.url||"");
 // Distinct IDs can contain the EXACT same recording (e.g. app/mobile).
 // Never promote the song that just played or count exact duplicate Git
 // blobs as new candidates. Similar BPM/chroma alone never proves identity.
 const audioSha=x=>{
  const value=String(x?.sha||"").toLowerCase();
  return /^[0-9a-f]{40}$/.test(value)?value:"";
 };
 const sourceSha=audioSha(deepLookup(from))||audioSha(old);
 const seenAudioShas=new Set(sourceSha?[sourceSha]:[]);
 let identicalAudioSkipped=0;
 // Indexed real-audio measurements: cheap and synchronous even for hundreds
 // of candidates. A missing analysis is NOT proof of matching beat.
 const indexed=[],unknown=[];
 for(const t of pool.slice(0,1800)){
  if(!t?.id||t.id===fromId)continue;
  const deep=deepLookup(t),candidateSha=audioSha(deep);
  if(candidateSha&&seenAudioShas.has(candidateSha)){
   identicalAudioSkipped++;continue;
  }
  if(candidateSha)seenAudioShas.add(candidateSha);
  const local=cache.get(source(t));
  const info=withValidatedVoice(deep,local);
  if(info)indexed.push({track:t,info});
  else unknown.push(t);
 }
 // When the deep index hasn't covered the library, decode only a bounded,
 // distributed sample. Prefer the already scheduled next songs and spread
 // the remainder across the playlist rather than just alphabetic entries.
 const extra=unknown.length?Math.min(isIOS?2:8,unknown.length):0;
 const picked=[];
 // Reserve one bounded analysis slot for the already scheduled next
 // track. It must not be starved by a burst of recent imports, especially
 // on iPhone where only two extra MP3 decodes are affordable.
 const scheduledUnknown=sequence.slice(0,3)
  .find(t=>unknown.some(x=>x.id===t.id));
 if(extra&&scheduledUnknown)picked.push(scheduledUnknown);
 // A library may already be populated when the DJ module loads, before
 // the onLibraryChange event can be delivered. Rank newly imported tracks
 // by their own addedAt metadata as well as runtime notifications.
 const addedTime=t=>{
  const raw=t?.aggiunto??t?.addedAt??t?.createdAt;
  const numeric=Number(raw);
  return Number.isFinite(numeric)&&numeric>0?numeric:Date.parse(raw)||0;
 };
 const freshImports=unknown.filter(t=>addedTime(t)>0)
  .sort((a,b)=>addedTime(b)-addedTime(a)).slice(0,25);
 const byPriority=new Set([...recentLibraryIds,...freshImports.map(t=>t.id)]);
 for(const id of byPriority){
  if(picked.length>=extra)break;
  const t=unknown.find(x=>x.id===id);
  if(t&&!picked.some(x=>x.id===id))picked.push(t);
 }
 for(const t of sequence.slice(0,3)){
  if(picked.length>=extra)break;
  if(unknown.some(x=>x.id===t.id)&&!picked.some(x=>x.id===t.id))picked.push(t);
 }
 for(let i=0;picked.length<extra&&i<extra*3;i++){
  const at=Math.min(unknown.length-1,Math.floor((i+.5)*unknown.length/(extra*3)));
  const t=unknown[at];
  if(t&&!picked.some(x=>x.id===t.id))picked.push(t);
 }
 const measured=indexed.slice();
 // At most two extra MP3 decodes concurrently. This is optional;
 // a fully indexed library never needs a bulk fetch.
 let cursor=0;
 async function worker(){
  while(cursor<picked.length){
   const t=picked[cursor++];
   if(!enabled||app.currentId()!==fromId||
      audio.duration-audio.currentTime<25)return;
   const info=await decode(t);
   if(info)measured.push({track:t,info});
  }
 }
 if(picked.length)await Promise.all(isIOS?[worker()]:[worker(),worker()]);
 if(!enabled||app.currentId()!==fromId||
    window.MusicBoxRoom?.isActive()||
    audio.duration-audio.currentTime<22)return {retry:false};
 // Count only physically justified BEAT plans, not a similarly keyed
 // song with a random groove. No candidate -> keep current order and
 // the verified quiet/silence fallback.
 const scored=[],partialScored=[],softScored=[],underlayScored=[],releaseScored=[],ambientScored=[],postludeScored=[],nearScored=[],sequenceScored=[],rhythmOrderScored=[];
 const rejected={weakIntro:0,noMusicalBridge:0,onlyQuiet:0};
 // Real-audio evidence funnel: do not invent beatmatches by relaxing safety.
 const candidateAudit={indexed:indexed.length,missingFromIndex:unknown.length,
  exactSameRecordingSkipped:identicalAudioSkipped,
  sampledForDecode:picked.length,measured:measured.length,
  outgoingBeatConfidence:Number.isFinite(old.beatConfidence)?old.beatConfidence:null,
  validIntros:0,validInternalEntries:0,verifiedPartialBeats:0,verifiedQuietIntros:0,closeTempo:0,withinNinePercent:0,
   candidateIntroFailures:{},introFailureSamples:[],
   eligiblePoolSize:pool.length,automaticQueueSize:sequence.length,
   closestTempo:[],outgoingBpm:Number.isFinite(old.bpm)?old.bpm:null,
   outgoingGridCorrected:old.tempoVerifiedByGrid===true,
   compatibleGroove:0,compatibleNotes:0,
  musicalOverlays:0,potentialBeatCues:0,verifiedBeats:0,subduedUnderlays:0,
    certificationFailures:{},certificationSamples:[]};
 // These are near matches, not certified playback candidates. Showing both
 // numbers prevents 'beatCandidates: 0' from falsely implying the library
 // has no songs with similar tempo or real beat patterns.
 let rhythmCandidates=0,harmonicCandidates=0,batchCount=0;
 for(const {track,info} of measured){
  // Also yield on PC: large library comparisons must not block audio events.
  if(++batchCount%24===0){
   await new Promise(resolve=>setTimeout(resolve,0));
   if(runGeneration!==shuffleGeneration||app.currentId()!==fromId||
      (typeof document!=="undefined"&&document.hidden))return {retry:false};
  }
  const bpmA=Number(old.bpm),bpmB=Number(info?.bpm);
  // Report tempo proximity BEFORE the intro veto. Previously "no BPM
  // match" or zero rhythm was misleading when all intros failed first.
  if(bpmA>0&&bpmB>0){
   const ratios=[.5,1,2].map(scale=>bpmA/(bpmB*scale));
   const nearest=ratios.reduce((x,y)=>
    Math.abs(Math.log2(x))<Math.abs(Math.log2(y))?x:y);
   const distance=Math.abs(Math.log2(nearest));
   if(distance<=Math.log2(1.09))candidateAudit.withinNinePercent++;
   const closest=candidateAudit.closestTempo;
   closest.push({id:track.id,bpm:+bpmB.toFixed(2),
    mismatchPercent:+((Math.pow(2,distance)-1)*100).toFixed(1),
    gridCorrected:info.tempoVerifiedByGrid===true});
   closest.sort((x,y)=>x.mismatchPercent-y.mismatchPercent);
   if(closest.length>4)closest.pop();
  }
  const firstLyric=app.mixLyricCues?.(track.id)?.first;
  const next=Number.isFinite(firstLyric)?{...info,firstLyricAt:Math.min(Number.isFinite(info?.firstLyricAt)?info.firstLyricAt:Infinity,firstLyric)}:info;
  const offline=typeof navigator!=='undefined'&&navigator.onLine===false;
  const commonReady=cue=>cue?.nativeCleanTail===true||!offline||window.MusicBoxCompositeMix?.isPrepared?.(cue,app.mixRunningContext?.())===true;
  const proposedInternal=typeof indexedStructuralBeatBridge==='function'?indexedStructuralBeatBridge(old,next,audio.duration):null;
  const internal=proposedInternal&&commonReady(proposedInternal)?proposedInternal:null;
  const introductionReason=internal?null:!info?"analisi assente":
   info.durationMismatch?"durata MP3 non corrispondente":
   !Number.isFinite(info.bpm)?"BPM non misurato":
   !Number.isFinite(info.beatConfidence)||info.beatConfidence<.12?
    "beat non affidabile":
   !Number.isFinite(info.introDrive)||info.introDrive<.11?
    "intro troppo debole":
   !hasImmediateMusicalIntro(info)?
    (Number.isFinite(info.first)&&
     info.first-(Number(info.safeIntroAt)||0)>1.3?
     "attacco musicale ritardato":"intro priva di ritmo immediato verificato"):null;
  if(introductionReason){
   rejected.weakIntro++;
   const fail=candidateAudit.candidateIntroFailures;
   fail[introductionReason]=(fail[introductionReason]||0)+1;
   if(candidateAudit.introFailureSamples.length<7)
    candidateAudit.introFailureSamples.push({
     id:track.id,reason:introductionReason,
     bpm:Number.isFinite(info?.bpm)?info.bpm:null,
     drive:Number.isFinite(info?.introDrive)?info.introDrive:null,
     first:Number.isFinite(info?.first)?info.first:null,
     safeIntroAt:Number.isFinite(info?.safeIntroAt)?info.safeIntroAt:null,
     beatConfidence:Number.isFinite(info?.beatConfidence)?info.beatConfidence:null,
     measuredQuietIntro:measuredQuietRhythmicIntro(info)
    });
   continue;
  }
  if(internal)candidateAudit.validInternalEntries++;else candidateAudit.validIntros++;
  if(measuredQuietRhythmicIntro(info))candidateAudit.verifiedQuietIntros++;
  if(bpmA>0&&bpmB>0&&old.beatConfidence>=.16){
   const ratio=[.5,1,2].map(scale=>bpmA/(bpmB*scale))
    .reduce((best,value)=>Math.abs(Math.log2(value))<Math.abs(Math.log2(best))?value:best);
   if(ratio>=.94&&ratio<=1.06){
    candidateAudit.closeTempo++;
    const rhythm=grooveAgreement(old,info);
    if(rhythm?.score>=.60){
     rhythmCandidates++;candidateAudit.compatibleGroove++;
     const harmony=similarNotes(old,info);
     if(harmony.focused>=.60&&harmony.phrase>=.45){
      harmonicCandidates++;candidateAudit.compatibleNotes++;
     }
     // Rhythm-only sorting never certifies a harmonic beat mix.
     if(rhythm.score>=.62&&ratio>=.945&&ratio<=1.055&&
        beatBearingIntro(info,.43)&&info.beatConfidence>=.16){
      const key=camelotMatch(old,info);
      const keyFit=key.weight>=.14?key.score:.5;
      const chroma=Number.isFinite(harmony.focused)?harmony.focused:0;
      const phrase=Number.isFinite(harmony.phrase)?harmony.phrase:0;
      // A groove resemblance alone is only a diagnostic. Reorder the
      // next song ONLY when tempo, notes, phrase and key pass a
      // separate modest safety floor; it never certifies any audio blend.
      const orderSafe=rhythm.score>=.78&&ratio>=.97&&ratio<=1.03&&
       chroma>=.52&&phrase>=.32&&
       (!((key?.weight||0)>=.14)||key.score>=.40);
      rhythmOrderScored.push({track,score:rhythm.score*.57+
       chroma*.18+phrase*.12+keyFit*.13-
       Math.abs(Math.log2(ratio))*.50,orderSafe});
     }
     // Spotify-style smart ordering is separate from mixing: if there is
     // no certified overlap, prefer an adjacent song with matching tempo,
     // measured drums and key rather than an unrelated random track.
     // This never gives permission to crossfade an unverified vocal outro.
     const key=typeof camelotMatch==="function"?camelotMatch(old,info):null;
     // A low-confidence key estimate is not grounds to reject an
     // otherwise measured rhythmic match. This tier changes the NEXT
     // song only; it never certifies an audio overlap or a vocal cut.
     const reliableKey=(key?.weight||0)>=.14;
     const boundaryStrong=Number.isFinite(harmony.focused)&&
      Number.isFinite(harmony.phrase)&&
      harmony.focused>=.65&&harmony.phrase>=.48;
     const keyCompatible=!reliableKey||key.score>=.55;
     const musicalProof=boundaryStrong&&
      (reliableKey?rhythm.score>=.69:
       rhythm.score>=.76&&harmony.focused>=.71);
     const quality=harmony.focused*.42+harmony.phrase*.22+
      rhythm.score*.27+(reliableKey?key.score*.09:.045)-
      Math.abs(Math.log2(ratio))*.65;
     if(ratio>=.945&&ratio<=1.055&&keyCompatible&&musicalProof){
      nearScored.push({track,score:quality});
     }else if(ratio>=.92&&ratio<=1.08&&
       rhythm.score>=.62&&Number.isFinite(harmony.focused)&&
       Number.isFinite(harmony.phrase)&&
       harmony.focused>=.58&&harmony.phrase>=.39&&
       (!reliableKey||key.score>=.40)){
      // Wider but still measured order-only fallback. Never turn this
      // into a beatCandidates value or permission to overlap vocals.
      sequenceScored.push({track,score:quality});
     }
    }
   }
  }
  let cue=internal||transition(old,next,audio.duration);
  if(!cue||cue.kind==="cut"||
     (Number.isFinite(cue.begin)&&cue.begin>old.last+.20)){
   const gentle=adaptiveLowBandContinuity(old,next,audio.duration);
   if(gentle)cue=gentle;
  }
  let musicallyPlayable=!!cue&&musicallyCompatibleOverlay(old,next,cue)&&(!cue.structuralBeat||commonReady(cue));
  if(cue&&!musicallyPlayable&&typeof certifiedAlternateRelease==="function"){
   const alternate=certifiedAlternateRelease(old,next,audio.duration,cue);
   if(alternate!==cue){cue=alternate;musicallyPlayable=true}
  }
  if(cue&&["beat","snap"].includes(cue.kind))candidateAudit.potentialBeatCues++;
  // Even when no identical drum pattern exists, a measured and voice-free
  // settled outro may permit a neutral quiet fade. Previously this second
  // choice was used by the live player but never considered when choosing
  // the next song from the library. Genuine verified beats still win first.
  if((!musicallyPlayable||cue.kind==="cut")&&
     typeof certifiedNeutralBridge==="function"){
   const quiet=certifiedNeutralBridge(old,next,audio.duration);
   if(quiet&&musicallyCompatibleOverlay(old,next,quiet)){
    cue=quiet;musicallyPlayable=true;
   }
  }
  // No matching BPM? This optional measured quiet release must pass
  // vocal safety independently. It is NOT a beatmatched overlap.
  if((!musicallyPlayable||cue?.kind==="cut")&&!isIOS&&
     typeof tempoFreeReleaseBridge==="function"){
   const release=tempoFreeReleaseBridge(old,next,audio.duration);
   if(release&&musicallyCompatibleOverlay(old,next,release)){
    cue=release;musicallyPlayable=true;
   }
  }
  // Never declare a "beat winner" on Safari if its actual mobile
  // overlay constraints would reject it at playback time.
  if(cue?.structuralBeat&&!commonReady(cue))musicallyPlayable=false;
  if(musicallyPlayable)candidateAudit.musicalOverlays++;
  const mobilePlayable=musicallyPlayable&&(!isIOS||
   (mobileMixAllowed(cue,old,lastLyric)&&
    iphoneBeatPairCertified(old,next,cue)&&iphoneQuietReleaseCertified(old,cue)));
  // Only a musically verified bridge earns the "beat" tier. A weak
  // rhythmic resemblance must NEVER outrank a safe next song.
  // Separately diagnose every gate, rather than reporting all failed
  // candidates as an unexplained zero. These are measurements only:
  // no rejection threshold, playback behaviour or certification is relaxed.
  const desktopCertified=musicallyPlayable&&!!cue&&
   desktopBeatPairCertified(old,next,cue);
  const iphoneReleaseCertified=desktopCertified&&
   iphoneQuietReleaseCertified(old,cue);
  const beatShapeCertified=!!cue&&
   ((cue.kind==="snap"&&cue.measuredBeatBridge&&
     cue.verifiedMicroBeat===true&&cue.fade>=.46)||
    (cue.kind==="beat"&&cue.fade>=2.7&&
     (cue.measuredFullBeat===true||cue.verifiedHarmonicBridge===true||cue.dropReleaseBridge===true||
      cue.instrumentalBeatBridge===true)));
  const verified=Boolean(mobilePlayable&&desktopCertified&&
   iphoneReleaseCertified&&beatShapeCertified);
  if(verified)candidateAudit.verifiedBeats++;
  else{
   const cause=!cue? "no_transition":cue.kind==="cut"?"direct_cut":
    !musicallyPlayable?"musical_overlap_veto":
    !mobilePlayable?"mobile_playback_veto":
    !desktopCertified?"desktop_beat_evidence_veto":
    !iphoneReleaseCertified?"outro_release_veto":
    !beatShapeCertified?"not_certified_beat_shape":"unknown";
   candidateAudit.certificationFailures[cause]=
    (candidateAudit.certificationFailures[cause]||0)+1;
   if(candidateAudit.certificationSamples.length<12)
    candidateAudit.certificationSamples.push({id:track.id,cause,
     cueKind:cue?.kind||null,
     fade:Number.isFinite(cue?.fade)?+cue.fade.toFixed(3):null,
     begin:Number.isFinite(cue?.begin)?+cue.begin.toFixed(3):null,
     sourceLast:Number.isFinite(old.last)?+old.last.toFixed(3):null,
     bpm:Number.isFinite(info?.bpm)?+info.bpm.toFixed(2):null});
  }
  if(!verified){
   if(mobilePlayable&&desktopCertified&&iphoneReleaseCertified&&cue?.structuralBeat&&cue.metricalRhythmic===true){
    candidateAudit.verifiedPartialBeats++;partialScored.push({track,cue,score:1+(cue.grooveScore||0)*.22});continue;
   }
   if(mobilePlayable&&cue?.measuredReleaseHandoff===true){
    // Genuine early audible music before the last recorded note.
    // This is cross-tempo continuity, explicitly NOT a beatmatch.
    releaseScored.push({track,cue,score:1.08+
     clamp((old.last-cue.begin)/5,0,1)*.16+
     clamp(info.introDrive,0,1)*.12});
    continue;
   }
   if(mobilePlayable&&cue?.tempoFreeRelease===true){
    // A real continuous segue, below all beat matches in priority.
    softScored.push({track,cue,score:1.10+
      clamp(info.introDrive,0,1)*.1});
    continue;
   }
   if(mobilePlayable&&cue?.neutralAmbientUnderlay===true){
    ambientScored.push({track,cue,
      score:1+clamp(info.introDrive,0,1)*.16+
       (Number.isFinite(info.introBassRatio)?
        info.introBassRatio*.13:0)});
    continue;
   }
   // A measured quiet RELEASE permits early musical continuity even
   // when no complete bass/beat match is certified. Keep it distinct
   // from actual rhythm-matched candidates and from postlude-only fades.
   if(!isIOS&&mobilePlayable&&cue?.measuredReleaseLeadIn===true){
    underlayScored.push({track,cue,
      score:1+(cue.score||0)/100*.52+
        (cue.grooveScore||0)*.18+
        clamp((old.last-cue.begin)/5,0,1)*.15});
    continue;
   }
   // This measured early intro is NOT a certified beatmatch.
   if(mobilePlayable&&cue?.subduedRhythmicUnderlay===true){
    candidateAudit.subduedUnderlays++;
    underlayScored.push({track,cue,score:1+(cue.score||0)/100*.53+
     (cue.grooveScore||0)*.23+
     clamp((old.last-cue.begin-4)/10,0,1)*.10+
     (cue.structuralMatch?.07:0)});
    continue;
   }
   // A finished low-energy postlude can also introduce a new song BEFORE
   // encoded EOF. No identical beat is claimed, and the source remains full.
   if(mobilePlayable&&cue?.nativeCleanTail===true){
    postludeScored.push({track,cue,score:1});
    continue;
   }
   if(mobilePlayable&&cue?.postMusicalTailUnderlay===true){
    const level=Number.isFinite(info.introDrive)?clamp(info.introDrive,0,1):0;
    const key=camelotMatch(old,next),notes=similarNotes(old,next);
    const keyScore=key.weight>=.14?clamp(key.score,0,1):.5;
    const harmony=Number.isFinite(notes?.focused)?clamp(notes.focused,0,1):.5;
    const gap=bpmGap(old,next),tempo=Number.isFinite(gap)?
      clamp(1-gap/25,0,1):.5;
    // Reward a clear early intro over a very late 1.6-second postlude,
    // but only AFTER voice safety has been independently established.
    const early=clamp((audio.duration-cue.begin-1.6)/8,0,1);
    // A clear intro is useful, but a compatible BPM and musical
    // phrase are more important than an unrelated loud start.
    const phrase=Number.isFinite(notes?.phrase)?
      clamp(notes.phrase,0,1):.5;
    postludeScored.push({track,cue,
      score:1+level*.16+keyScore*.14+harmony*.22+
       phrase*.12+tempo*.20+early*.12});
    continue;
   }
   // Only as a SECOND choice: a measured musical decay may permit a
   // short, audible overlap even when no two percussion patterns match.
   // Never silently count this as a verified beat or shorten a vocal.
   const safeSoft=Boolean(mobilePlayable&&
    iphoneQuietReleaseCertified(old,cue)&&cue&&cue.kind==="soft"&&
    (cue.fade>=2.35||cue.mobileSilentBridge===true)&&
    cue.quietCertified===true&&info.introDrive>=.43&&
    (cue.mobileSilentBridge||cue.neutralRelease||
     cue.verifiedDecayAfterLyrics||cue.dropReleaseBridge||
     (Number.isFinite(cue.safeOutroAt)&&cue.safeOutroAt<=cue.begin+.25))&&
    (!Number.isFinite(old.lastVoiceAt)||old.lastVoiceAt<=cue.begin-1.3)&&
    (!Number.isFinite(old.lastLyricAt)||old.lastLyricAt<=cue.begin-4)&&
    (!Number.isFinite(next.firstVoiceAt)||next.firstVoiceAt>=3)&&
    (!Number.isFinite(next.firstLyricAt)||next.firstLyricAt>=3));
   if(safeSoft){
    // A quiet outro is safe, but not every next song will sound equally
    // natural. Prefer harmonic/key/tempo continuity within this safe tier,
    // never use the score as permission to cut a vocal or fake matching beats.
    const key=camelotMatch(old,next),notes=similarNotes(old,next);
    const ratios=[.5,1,2].map(scale=>Number(old.bpm)/(Number(next.bpm)*scale));
    const tempo=ratios.reduce((best,r)=>
      Math.abs(Math.log2(r))<Math.abs(Math.log2(best))?r:best);
    const tempoFit=Number.isFinite(tempo)&&tempo>0?
      clamp(1-Math.abs(Math.log2(tempo))/.24,0,1):.5;
    const toneFit=Number.isFinite(notes?.focused)?clamp(notes.focused,0,1):.5;
    const phraseFit=Number.isFinite(notes?.phrase)?clamp(notes.phrase,0,1):.5;
    const keyFit=key?.weight>=.14?clamp(key.score,0,1):.5;
    const score=1+Math.min(.16,cue.fade*.025)+info.introDrive*.10+
     (Number(cue.grooveScore)||0)*.07+
     toneFit*.13+phraseFit*.07+keyFit*.13+tempoFit*.08;
    softScored.push({track,cue,score});
   }else{
    // A song whose final musical impact has FINISHED may still have
    // several seconds of low-level recorded room tone. On desktop,
    // choose a new song with an actually audible opening so listeners
    // do not wait through TWO quiet intros. Never override manual queues.
    // This tier is a neutral postlude join, never a matched-beat claim.
    const post=(!isIOS&&info.introDrive>=.43&&
      typeof desktopMeasuredPostludeBridge==="function")?
      desktopMeasuredPostludeBridge(old,next,audio.duration):null;
    if(post&&musicallyCompatibleOverlay(old,next,post)){
     const notes=similarNotes(old,next),drums=grooveAgreement(old,next);
     const key=camelotMatch(old,next),gap=bpmGap(old,next);
     const intro=clamp(info.introDrive,0,1);
     const rhythm=Number.isFinite(drums?.score)?clamp(drums.score,0,1):0;
     const harmony=Number.isFinite(notes?.focused)?clamp(notes.focused,0,1):0;
     const keyFit=Number.isFinite(key?.score)?clamp(key.score,0,1):0;
     const tempoFit=Number.isFinite(gap)?clamp(1-gap/22,0,1):0;
     const score=1+intro*.28+rhythm*.16+harmony*.08+
      keyFit*.06+tempoFit*.12;
     postludeScored.push({track,cue:post,score});
    }else if(!cue)rejected.noMusicalBridge++;
    else rejected.onlyQuiet++;
   }
   continue;
  }
  // Real source measurements and valid cue outweigh global BPM similarity.
  const score=1+(Number(cue.grooveScore)||0)*.22+
   (Number(cue.score)||0)/100*.15+
   (Number(cue.beatGridScore)||0)*.24+
   Math.min(.12,Math.max(0,cue.fade)/45);
  scored.push({track,cue,score});
 }
 // A beat-compatible automatic successor is preferable to a change
 // during silence. Pick only from the already measured rhythm candidates,
 // and keep manual user queues completely outside this selector.
 const impactScored=[];
 if(!isIOS&&rhythmOrderScored.length){
  const byId=new Map(measured.map(({track,info})=>[track.id,info]));
  for(const candidate of rhythmOrderScored){
   const info=byId.get(candidate.track.id);
   const cue=info&&desktopFinalImpactRelay(old,info,audio.duration);
   // A verified beat-grid join is ideal. A final-impact RELAY is a
   // different, safer musical option: the final measured kick triggers the
   // next intro as the old note decays. Requiring an identical multi-bar
   // onset sequence here rejected every actual candidate and left silence.
   // Still demand compatible boundary notes, tempo/key and measured groove;
   // never describe this lower tier as a certified harmonic beatmatch.
   if(!cue||!musicallyCompatibleOverlay(old,info,cue))continue;
   const notes=similarNotes(old,info),drums=grooveAgreement(old,info);
   const key=camelotMatch(old,info);
   const evidence=typeof rhythmicGridEvidence==="function"?
    rhythmicGridEvidence(old,info):null;
   const exactGrid=Boolean(evidence?.longCompatible);
   // A global volume/groove score without measured outgoing and incoming
   // drum transients can be completely flat. Both MP3s need actual
   // nonconstant 4-second onset profiles before a final-beat relay.
   const measuredPulse=v=>Array.isArray(v)&&v.length===96&&
    v.every(Number.isFinite)&&Math.max(...v)-Math.min(...v)>=.35;
   const credibleRelay=Boolean(measuredPulse(old.outroOnset)&&
    measuredPulse(info.introOnset)&&drums&&drums.score>=.70&&
    Number.isFinite(notes?.focused)&&notes.focused>=.65&&
    Number.isFinite(notes?.phrase)&&notes.phrase>=.50&&
    (key.weight<.14||key.score>=.52)&&
    (!notes.alignment||!Number.isFinite(notes.alignment.score)||
     notes.alignment.score<=0||notes.alignment.score>=.53));
   if(!exactGrid&&!credibleRelay)continue;
   const score=1+clamp(info.introDrive,0,1)*.14+
    clamp(drums?.score||0,0,1)*.27+
    clamp(notes?.focused||0,0,1)*.11+
    clamp(notes?.phrase||0,0,1)*.08+
    (exactGrid?.08:0);
   impactScored.push({track:candidate.track,cue,score});
  }
 }
 scored.sort((a,b)=>b.score-a.score);
 // Among nearby, ALREADY certified full mixes, use the audible rendered
 // timing instead of rewarding only a similar drum amplitude contour.
 // This grants no new certificate and cannot select outside the fresh pool.
 const renderedQuality=item=>{
  const p=item?.cue,r=p?.composite?.postRenderRhythm;
  if(p?.measuredFullBeat!==true||p.composite?.rhythmVerified!==true||r?.accepted!==true||
     r.method!=='rendered-hpss-attacks-v1'||r.mode!=='full-pcm'||!Number.isFinite(r.rmsSeconds))return null;
  return [p.tempo===1&&r.rmsSeconds<=.025?0:1,r.downbeatsVerified===true?0:1,Math.floor(r.rmsSeconds/.005)];
 };
 const compareRendered=(a,b)=>{
  const x=renderedQuality(a),y=renderedQuality(b);if(!x||!y)return 0;
  for(let i=0;i<x.length;i++)if(x[i]!==y[i])return x[i]-y[i];return 0;
 };
 let renderPreference=null;
 if(scored.length>1&&renderedQuality(scored[0])){
  const previous=scored[0],nearby=scored.filter(x=>x.score>=previous.score*.97&&renderedQuality(x));
  nearby.sort((a,b)=>compareRendered(a,b)||b.score-a.score);
  const measuredBest=nearby[0];
  if(measuredBest&&compareRendered(measuredBest,previous)<0){
   scored.splice(scored.indexOf(measuredBest),1);scored.unshift(measuredBest);
   renderPreference={method:'rendered-precision-within-musical-tier-v1',previous:previous.track.id,chosen:measuredBest.track.id,
    maximumRelativeScoreLoss:.03,previousRms:previous.cue.composite.postRenderRhythm.rmsSeconds,
    chosenRms:measuredBest.cue.composite.postRenderRhythm.rmsSeconds};
  }
 }
 impactScored.sort((a,b)=>b.score-a.score);
 softScored.sort((a,b)=>b.score-a.score);
 underlayScored.sort((a,b)=>b.score-a.score);
 releaseScored.sort((a,b)=>b.score-a.score);
 ambientScored.sort((a,b)=>b.score-a.score);
 postludeScored.sort((a,b)=>b.score-a.score);
 nearScored.sort((a,b)=>b.score-a.score);
 sequenceScored.sort((a,b)=>b.score-a.score);
 rhythmOrderScored.sort((a,b)=>b.score-a.score);
 // Measured groove is an ORDER-ONLY fallback: never grant permission
 // to overlap or shorten the outgoing protected vocal/instrumental ending.
 const safeRhythmOrder=rhythmOrderScored.filter(x=>x.orderSafe===true);
 // Order-only fallback is still preferable to an unrelated random song,
 // but absolutely never gains permission to overlap a sung ending.
 // Prefer a next song with actually compatible notes and drums.
 // Prioritize a transition that the iPhone/desktop mixer can genuinely
 // PLAY over a rhythm/key resemblance that cannot produce a mix.
 // A similar drum pattern without compatible notes is NOT a DJ match.
 // Keep those near-misses only in diagnostics, never in the chosen queue.
 // The ten random previews are not fixed: the actual next track is
 // promoted from the full library. A final-impact overlap only ranks here
 // after independently validated rhythmic-grid evidence; otherwise a
 // safe, verified release takes precedence over guessing at beat identity.
 partialScored.sort((a,b)=>b.score-a.score);
 const choicePool=scored.length?scored:partialScored.length?partialScored:impactScored.length?impactScored:
  underlayScored.length?underlayScored:
  releaseScored.length?releaseScored:
  softScored.length?softScored:postludeScored.length?postludeScored:
  ambientScored.length?ambientScored:
  nearScored.length?nearScored:sequenceScored.length?sequenceScored:
  safeRhythmOrder.length?safeRhythmOrder:[];
 const limitingStage=releaseScored.length&&!candidateAudit.verifiedBeats?
   "BPM non allineati: raccordo anticipato sul finale reale, non beatmatch":
  !candidateAudit.validIntros&&!candidateAudit.validInternalEntries?"nessun ingresso verificabile":
  !Number.isFinite(old.beatConfidence)||old.beatConfidence<.16?
   "beat del brano in uscita non abbastanza affidabile":
  !candidateAudit.closeTempo?"nessun BPM compatibile col brano in uscita":
  !candidateAudit.compatibleGroove?"finali e intro senza groove sufficientemente simile":
  !candidateAudit.compatibleNotes?"groove vicino, ma note e frasi non compatibili":
  !candidateAudit.musicalOverlays?"nessun punto di sovrapposizione musicale sicuro":
  !candidateAudit.verifiedBeats?"il punto di mix non supera i controlli di sicurezza":
  "transizioni certificate presenti";
 let sequenceLookahead=null;
 // A safe current raccordo can lead into a subsequent certified full or partial mix.
 // Consider only the SAME already-certified current tier, within 12% of
 // its best musical score. Never replace a current full/partial beat,
 // invent a certificate, escape the fresh scope or reorder a manual queue.
 if(!scored.length&&!partialScored.length&&choicePool.length>1){
  const byId=new Map(measured.map(x=>[x.track.id,x])),bySha=new Map(measured.map(x=>[audioSha(x.info),x]));
  const top=choicePool[0].score,offline=typeof navigator!=='undefined'&&navigator.onLine===false;
  for(const candidate of choicePool.filter(x=>x.score>=top*.88).slice(0,256)){
   const source=byId.get(candidate.track.id);if(!source?.info)continue;
   const targets=new Set([...Object.keys(source.info.structuralBeatPlans||{}),...Object.keys(source.info.pcmBeatPlans||{})]);
   if(!targets.size)continue;
   const lyric=app.mixLyricCues?.(candidate.track.id),from={...source.info,mixPosition:0,
    ...(Number.isFinite(lyric?.last)?{lastLyricAt:Math.max(Number(source.info.lastLyricAt)||0,lyric.last),lyricStarts:lyric.starts||[]}: {})};
   for(const sha of targets){
    const follower=bySha.get(sha);if(!follower||follower.track.id===candidate.track.id||sha===audioSha(from))continue;
    const lrc=app.mixLyricCues?.(follower.track.id),to=Number.isFinite(lrc?.first)?{...follower.info,
     firstLyricAt:Math.min(Number.isFinite(follower.info.firstLyricAt)?follower.info.firstLyricAt:Infinity,lrc.first)}:follower.info;
    const cue=transition(from,to,from.duration);
    if(!(cue?.measuredFullBeat||cue?.metricalRhythmic&&cue?.structuralBeat)||cue.entry>.001||!musicallyCompatibleOverlay(from,to,cue)||!desktopBeatPairCertified(from,to,cue)||
       !iphoneQuietReleaseCertified(from,cue)||
       isIOS&&(!mobileMixAllowed(cue,from,from.lastLyricAt)||!iphoneBeatPairCertified(from,to,cue)))continue;
    const common=window.MusicBoxCompositeMix?.supports?.(cue)===true;
    if(cue.structuralBeat&&!common||isIOS&&!common&&!(cue.outputHeadroom>=.999)||
       offline&&common&&window.MusicBoxCompositeMix?.isPrepared?.(cue,app.mixRunningContext?.())!==true)continue;
    const rank=cue.measuredFullBeat?2:1;
    if(rank>(candidate.continuation?.rank||0)){
     candidate.sequenceScore=candidate.score+top*.12*rank/2;
     candidate.continuation={from:candidate.track.id,to:follower.track.id,kind:cue.kind,fade:cue.fade,rank,measuredFullBeat:!!cue.measuredFullBeat,metricalRhythmic:!!cue.metricalRhythmic};
    }
    if(rank===2)break;
   }
  }
  choicePool.sort((a,b)=>(b.sequenceScore??b.score)-(a.sequenceScore??a.score)||b.score-a.score);
  if(choicePool[0]?.continuation)sequenceLookahead=choicePool[0].continuation;
 }
 // Preserve a future verified partner. Only order heuristics / a <=9% filtered bed
 // may yield to a natural handoff preparing a real verified rhythmic mix;
 // existing full/partial beats and stronger current raccordi keep priority.
 let futurePartnerReservation=null;
 const queueState=app.mixShuffleSelection?.();
 const liveFreshIds=new Set((app.mixShufflePool?.()||pool).map(t=>t.id));
 const freshMeasured=measured.filter(x=>liveFreshIds.has(x.track.id));
 if(!queueState?.manualCount&&!queueState?.userReordered&&!scored.length&&!partialScored.length&&freshMeasured.length>2){
  const byId=new Map(freshMeasured.map(x=>[x.track.id,x])),bySha=new Map(freshMeasured.filter(x=>audioSha(x.info)).map(x=>[audioSha(x.info),x]));
  const reserved=new Map(),reservedRanks=new Map(),reservedLinks=new Map(),offline=typeof navigator!=='undefined'&&navigator.onLine===false;let checked=0;
  opportunityScan:for(const source of freshMeasured){
   const shaA=audioSha(source.info);if(!shaA)continue;
   const keys=new Set([...Object.keys(source.info.structuralBeatPlans||{}),...Object.keys(source.info.pcmBeatPlans||{})]);
   if(!keys.size)continue;
   const lyric=app.mixLyricCues?.(source.track.id),from={...source.info,mixPosition:0,
    ...(Number.isFinite(lyric?.last)?{lastLyricAt:Math.max(Number(source.info.lastLyricAt)||0,lyric.last)}:{}),
    lyricStarts:[...(source.info.lyricStarts||[]),...(lyric?.starts||[])]};
   for(const sha of keys){
    const follower=bySha.get(sha);if(!follower||sha===shaA)continue;if(checked>=128)break opportunityScan;checked++;
    const lrc=app.mixLyricCues?.(follower.track.id),to=Number.isFinite(lrc?.first)?{...follower.info,firstLyricAt:Math.min(Number.isFinite(follower.info.firstLyricAt)?follower.info.firstLyricAt:Infinity,lrc.first)}:follower.info;
    const indexedCue=indexedStructuralBeatBridge(from,to,from.duration)||indexedFullBeatBridge(from,to,from.duration);
    if(!(indexedCue?.measuredFullBeat||indexedCue?.metricalRhythmic&&indexedCue?.structuralBeat)||indexedCue.entry>.001)continue;
    const cue=transition(from,to,from.duration);
    if(!(cue?.measuredFullBeat||cue?.metricalRhythmic&&cue?.structuralBeat)||cue.entry>.001||!musicallyCompatibleOverlay(from,to,cue)||!desktopBeatPairCertified(from,to,cue)||!iphoneQuietReleaseCertified(from,cue)||
       isIOS&&(!mobileMixAllowed(cue,from,from.lastLyricAt)||!iphoneBeatPairCertified(from,to,cue)))continue;
    const common=window.MusicBoxCompositeMix?.supports?.(cue)===true;
    if(cue.structuralBeat&&!common||isIOS&&!common&&!(cue.outputHeadroom>=.999)||offline&&common&&window.MusicBoxCompositeMix?.isPrepared?.(cue,app.mixRunningContext?.())!==true)continue;
    if(!reserved.has(sha))reserved.set(sha,[]);reserved.get(sha).push(source.track.id);reservedRanks.set(sha,Math.max(reservedRanks.get(sha)||0,cue.measuredFullBeat?2:1));
    reservedLinks.set(sha+'|'+source.track.id,{from:source.track.id,to:follower.track.id,kind:cue.kind,fade:cue.fade,rank:cue.measuredFullBeat?2:1,measuredFullBeat:!!cue.measuredFullBeat,metricalRhythmic:!!cue.metricalRhythmic});
   }
  }
  const shaOf=c=>audioSha(byId.get(c?.track?.id)?.info),base=choicePool[0];
  let replacement=null,protectedSha='';
  const orderOnly=!choicePool.length||choicePool===nearScored||choicePool===sequenceScored||choicePool===safeRhythmOrder||choicePool===ambientScored;
  const endangered=base?shaOf(base):audioSha(byId.get(initialFirst)?.info);
  if(orderOnly&&reserved.has(endangered)&&(base?.continuation?.rank||0)<reservedRanks.get(endangered)){
   const source=reserved.get(endangered).map(id=>byId.get(id)).filter(x=>x&&
    (reservedRanks.get(audioSha(x.info))||0)<=reservedRanks.get(endangered))
    .sort((a,b)=>reservedLinks.get(endangered+'|'+b.track.id).rank-reservedLinks.get(endangered+'|'+a.track.id).rank)[0];
   if(source){replacement={track:source.track,cue:null,score:0,reservationOrderOnly:true,continuation:reservedLinks.get(endangered+'|'+source.track.id)};protectedSha=endangered;choicePool.push(replacement);}
  }
  // A completed musical ending has no concurrent phrase/BPM to match.
  // When two validated postludes use the identical outgoing envelope and
  // both original intros are audible immediately, prepare the certified
  // predecessor instead of spending its follower on a natural change.
  // Recheck both actual plans; this does not certify a new overlap.
  const identicalPostlude=c=>{
   if(!base||choicePool!==postludeScored||!c||c===base)return false;
   const a=byId.get(base.track.id)?.info,b=byId.get(c.track.id)?.info;
   if(!a||!b)return false;
   const x=transition(old,a,audio.duration),y=transition(old,b,audio.duration);
   const valid=(p,t)=>p?.postMusicalTailUnderlay===true&&p.preserveTail===true&&p.entry===0&&p.tempo===1&&
    p.begin>old.last+.20&&musicallyCompatibleOverlay(old,t,p)&&
    t.musicalContent?.wholeCoverageVerified===true&&t.musicalContent.sourceSha===audioSha(t)&&Number.isFinite(t.musicalContent.audibleStart)&&t.musicalContent.audibleStart<=.25;
   return valid(x,a)&&valid(y,b)&&['begin','end','fade','gain'].every(k=>x[k]===y[k]);
  };
  if(!replacement&&base&&reservedRanks.get(shaOf(base))===2&&(base.continuation?.rank||0)<2){
   replacement=choicePool.find(c=>liveFreshIds.has(c.track.id)&&reservedLinks.get(shaOf(base)+'|'+c.track.id)?.rank===2&&identicalPostlude(c));
   if(replacement){protectedSha=shaOf(base);replacement.continuation=reservedLinks.get(protectedSha+'|'+replacement.track.id);replacement.reservationEquivalentPostlude=true;}
  }
  if(!replacement&&base&&reserved.has(shaOf(base))&&(base.continuation?.rank||0)<reservedRanks.get(shaOf(base))){
   replacement=choicePool.find(c=>liveFreshIds.has(c.track.id)&&c.score>=base.score*.97&&(!reserved.has(shaOf(c))||reservedRanks.get(shaOf(c))<reservedRanks.get(shaOf(base))||(c.continuation?.rank||0)>=reservedRanks.get(shaOf(c))));protectedSha=shaOf(base);
  }else if(!replacement&&!base&&reserved.has(audioSha(byId.get(initialFirst)?.info))){
   const next=sequence.map(t=>byId.get(t.id)).find(x=>x&&!reserved.has(audioSha(x.info)))||freshMeasured.find(x=>!reserved.has(audioSha(x.info)));
   if(next){replacement={track:next.track,cue:null,score:0,reservationOrderOnly:true};protectedSha=audioSha(byId.get(initialFirst).info);choicePool.push(replacement);}
  }
  if(replacement){
   const ix=choicePool.indexOf(replacement);if(ix>=0)choicePool.splice(ix,1);choicePool.unshift(replacement);
   sequenceLookahead=replacement.continuation||null;
   futurePartnerReservation={method:'fresh-certified-partner-preservation-v1',protectedSha,futureSources:reserved.get(protectedSha),protectedRank:reservedRanks.get(protectedSha),chosen:replacement.track.id,maximumRelativeCurrentScoreLoss:replacement.reservationOrderOnly||replacement.reservationEquivalentPostlude?null:.03,currentTransition:replacement.reservationEquivalentPostlude?'identical-validated-postlude':replacement.reservationOrderOnly?'natural-or-quiet-underlay':'same-certified-tier',checkedLinks:checked};
  }
 }
 const best=choicePool[0],current=choicePool.find(x=>x.track.id===initialFirst);
 const renderedChoice=Boolean(scored.length&&best&&current&&renderedQuality(best)&&renderedQuality(current)&&
  best.score>=current.score*.97&&compareRendered(best,current)<0);
 if(renderedChoice&&!renderPreference)renderPreference={method:'rendered-precision-within-musical-tier-v1',
  previous:current.track.id,chosen:best.track.id,maximumRelativeScoreLoss:.03,
  previousRms:current.cue.composite.postRenderRhythm.rmsSeconds,chosenRms:best.cue.composite.postRenderRhythm.rmsSeconds};
 const noMatch=!best;
 if(best&&best.track.id!==initialFirst&&
    (!current||(best.sequenceScore??best.score)>(current.sequenceScore??current.score)+.045||
      renderedChoice||futurePartnerReservation)){
  if(runGeneration!==null&&runGeneration!==shuffleGeneration)return {retry:false};
  const selected=app.mixSelectShuffle({fromId,initialFirst,pickId:best.track.id});
  if(selected){
   shuffleLastDecision={outgoing:fromId,checked:measured.length,available:pool.length,
    beatCandidates:scored.length,partialBeatCandidates:partialScored.length,softCandidates:softScored.length,
   underlayCandidates:underlayScored.length,releaseCandidates:releaseScored.length,
    impactCandidates:impactScored.length,postludeCandidates:postludeScored.length,
    ambientCandidates:ambientScored.length,nearCandidates:nearScored.length,sequenceCandidates:sequenceScored.length,
    rhythmCandidates,harmonicCandidates,rhythmOrderCandidates:rhythmOrderScored.length,
     rhythmOrderPickableCandidates:safeRhythmOrder.length,
    rejected,candidateAudit,limitingStage,chosen:best.track.id,sequenceLookahead,renderPreference,futurePartnerReservation,
    shortRhythmicMix:!!best.cue?.rhythmicUnderlay,
    reason:best.reservationOrderOnly?'prossima transizione ritmica preparata; finale corrente preservato':scored.length?(best.cue?.rhythmicUnderlay?
     "raccordo ritmico breve, finale preservato":"beat certificato"):partialScored.length?
     "transizione ritmica parziale verificata (non beatmatch completo)":impactScored.length?
     "ingresso sul colpo finale misurato, non beatmatch armonico":underlayScored.length?
      (best.cue?.measuredReleaseLeadIn?
      "introduzione anticipata sul rilascio musicale misurato, finale integro":
      "ingresso ritmico anticipato, originale preservato"):releaseScored.length?
     "intro anticipata sul finale ancora udibile, senza falsi beatmatch":softScored.length?
     "sfumatura su finale quieto (non beat uguali)":postludeScored.length?
     "raccordo dopo ultimo suono, ingresso musicale subito udibile":ambientScored.length?
     "introduzione filtrata a basso volume, finale integro (non beatmatch)":nearScored.length?
     "ordine per BPM, groove e tonalita":sequenceScored.length?
      "ordine ritmico prudente (nessun mix forzato)":
      "ordine basato su groove misurato (nessuna sovrapposizione autorizzata)"};
   console.info(scored.length?"[Music Box DJ] Scelta automatica: beat verificato in libreria":
    impactScored.length?"[Music Box DJ] Scelta automatica: beat FINALE reale, fade controllato":
    underlayScored.length?"[Music Box DJ] Scelta automatica: ingresso ritmico prima del finale":
    releaseScored.length?"[Music Box DJ] Scelta automatica: intro sul finale misurato (BPM liberi)":
    softScored.length?"[Music Box DJ] Scelta automatica: rilascio quieto verificato":
    postludeScored.length?"[Music Box DJ] Scelta automatica: coda musicale conclusa, intro udibile":
    ambientScored.length?"[Music Box DJ] Scelta automatica: raccordo neutro filtrato, non beatmatch":
    nearScored.length?"[Music Box DJ] Scelta automatica: note e groove affini":
    sequenceScored.length?"[Music Box DJ] Scelta automatica: ritmo e tonalita affini (senza taglio forzato)":
     "[Music Box DJ] Scelta automatica: groove reale affine, passaggio prudente",
    {outgoing:fromId,incoming:best.track.id,
     fade:best.cue?.fade?.toFixed(1)??null,
     checked:measured.length,available:pool.length});
   return {retry:false,selected:true};
  }
 }
 // Obsolete vocal evidence must not overwrite a fresh selection.
 if(runGeneration!==null&&runGeneration!==shuffleGeneration)return {retry:false};
 // If analysis coverage is incomplete, retry later once more metadata
 // becomes available, instead of permanently locking the song to silence.
 shuffleLastDecision={outgoing:fromId,checked:measured.length,available:pool.length,
  beatCandidates:scored.length,partialBeatCandidates:partialScored.length,softCandidates:softScored.length,
   underlayCandidates:underlayScored.length,releaseCandidates:releaseScored.length,
  impactCandidates:impactScored.length,postludeCandidates:postludeScored.length,
  ambientCandidates:ambientScored.length,nearCandidates:nearScored.length,sequenceCandidates:sequenceScored.length,
  rhythmCandidates,harmonicCandidates,rhythmOrderCandidates:rhythmOrderScored.length,
     rhythmOrderPickableCandidates:safeRhythmOrder.length,
   rejected,candidateAudit,limitingStage,chosen:current?.track.id||null,sequenceLookahead,futurePartnerReservation,
   vocalModelReady:!!old.voiceModel,
   outgoingVoiceScannedThroughEnd:!!(old.voiceModel&&
    Number.isFinite(old.voiceScannedEnd)&&Number.isFinite(old.last)&&
    old.voiceScannedEnd>=old.last-1),
   protectedEnding:old.protectedEnding===true,dropReleaseVerified:!!old.dropRelease,
  reason:noMatch?"nessuna sovrapposizione o sequenza affidabile nei brani analizzati":
   scored.length?"brano in coda gia compatibile con il beat":partialScored.length?"brano in coda compatibile con il raccordo ritmico parziale":
   underlayScored.length?"brano in coda gia compatibile con ingresso ritmico cauto":
   softScored.length?"brano in coda compatibile con una sfumatura quieta":
   postludeScored.length?"brano in coda adatto al raccordo dopo l'ultimo suono":
   ambientScored.length?"brano in coda adatto a una introduzione filtrata e prudente":
   nearScored.length?"brano in coda gia simile per BPM, groove e note":
    sequenceScored.length?"brano in coda gia selezionato per ritmo e note":
    rhythmOrderScored.length?"brano in coda gia affine per percussioni":
    "nessun ritmo affidabile: raccordo continuo al cambio brano",
  indexAudioReady:!!deepIndex,
  lastKnownVocal:Number.isFinite(old.lastVoiceAt)?old.lastVoiceAt:null,
  lastLyric:Number.isFinite(old.lastLyricAt)?old.lastLyricAt:null};
 console.info("[Music Box DJ] Ricerca beat in libreria: "+
  scored.length+" beat verificati, "+underlayScored.length+
  " ingressi ritmici cauti, "+softScored.length+" sfumature, "+
  impactScored.length+" attacchi sul colpo finale, "+
  postludeScored.length+" raccordi su finale concluso, "+
  ambientScored.length+" raccordi neutri filtrati, "+
  nearScored.length+" brani affini, "+rhythmCandidates+
  " ritmi compatibili, "+rhythmOrderScored.length+
  " ordini ritmici su "+measured.length+" analizzati. "+
  shuffleLastDecision.reason+(noMatch?" · filtro: "+limitingStage:""));
 return {retry:unknown.length>picked.length&&noMatch,
  checked:measured.length,missing:unknown.length,noMatch};
}
let recentLibraryIds=[];
let shuffleBusy=false,shuffleRetryAt=0,shuffleAttempts=0,shuffleGeneration=0;
let shuffleLastDecision=null,shuffleLastLyricFor="",shuffleLastLyric=null;
function rearmShuffleAfterVocalScan(id){
 const app=bridge(),audio=app?.audio?.();
 if(!enabled||mixing||active||mobileActive||app?.currentId?.()!==id||
    !audio||!Number.isFinite(audio.duration)||
    audio.duration-audio.currentTime<25)return false;
 shuffleGeneration++;shuffleBusy=false;shuffleRunFor="";
 shuffleRetryAt=0;shuffleAttempts=0;
 return true;
}
function maybeReorderShuffle(app,audio,id){
 if(!enabled||shuffleBusy||shuffleRunFor===id||
    Date.now()<shuffleRetryAt||shuffleAttempts>=4)return;
 const list=app.mixShuffleCandidates?.();
 if(!list?.length)return;
 shuffleBusy=true;shuffleAttempts++;
 const generation=shuffleGeneration;
 intelligentShuffle(app,audio,id).then(result=>{
  if(generation!==shuffleGeneration||app.currentId()!==id)return;
  if(result?.selected||!result?.retry)shuffleRunFor=id;
  else shuffleRetryAt=Date.now()+Math.min(20000,6000*shuffleAttempts);
 }).catch(error=>{
  if(generation===shuffleGeneration&&app.currentId()===id)
   shuffleRetryAt=Date.now()+12000;
 }).finally(()=>{
  // A stale download from the previous song cannot unlock, relock or
  // postpone the new song's candidate search.
  if(generation===shuffleGeneration)shuffleBusy=false;
 });
}
function smartScore(a,b){
 if(!a||!b||a.durationMismatch||b.durationMismatch)return -Infinity;
 // Half-time and double-time are the same pulse, but not identical BPM.
 const gap=bpmGap(a,b);
 if(!Number.isFinite(gap))return -Infinity;
 const beat=clamp(1-gap/19,0,1);
 const notes=similarNotes(a,b);
 const harmony=notes.matches?clamp(notes.score??0,0,1):0;
 const level=a.level&&b.level?clamp(1-Math.abs(Math.log2(a.level/b.level))/3,0,1):.5;
 const key=camelotMatch(a,b);
 const groove=grooveAgreement(a,b);
 // For shuffle, prefer the next song whose opening drums actually fit
 // the outgoing eight-beat pattern, not just a nearby BPM/key.
 // When either file cannot be analyzed, keep the earlier scoring method.
 const base=groove?
  beat*.26+harmony*.39+level*.08+groove.score*.27:
  beat*.34+harmony*.56+level*.10;
 const matchedBeatBonus=groove?.score>=.80&&notes.matches&&gap<=8?.035:0;
 return clamp((base*(1-key.weight)+key.score*key.weight+matchedBeatBonus)*
  ((b.introDrive===undefined||b.introDrive>=.32)?1:.73),0,1);
}

async function suggestSmartOrder(){
 const app=bridge(),state=$("mixSmartStatus"),list=$("mixSmartList"),add=$("mixSmartAdd");
 if(!app?.mixCandidates||window.MusicBoxRoom?.isActive()){
  if(state)state.textContent="Esci dall'ascolto condiviso prima di creare una sequenza.";
  return;
 }
 if(navigator.connection?.saveData||
    /^(slow-)?2g$|^3g$/i.test(String(navigator.connection?.effectiveType||""))){
  if(state)state.textContent="Risparmio dati o connessione lenta: analisi rimandata per non consumare traffico.";
  return;
 }
 const generation=++smartRun;
 smartSuggested=[];if(add)add.disabled=true;
 if(list)list.replaceChildren();
 const currentId=app.currentId(),current=app.allTracks()?.find(t=>t.id===currentId);
 const candidates=app.mixCandidates().filter(t=>t?.id&&t.url);
 if(!current||!candidates.length){
  if(state)state.textContent="Avvia una canzone e apri una playlist con altri brani disponibili.";
  return;
 }
 // Un campione di tutta la selezione, non soltanto i primi artisti
 // dell'ordinamento alfabetico. Al massimo 8 MP3 da analizzare su PC.
 const max=isIOS?4:8,count=Math.min(max,candidates.length),picked=[];
 for(let k=0;k<count;k++){
  const at=Math.min(candidates.length-1,Math.floor((k+.5)*candidates.length/count));
  const track=candidates[at];
  if(track&&!picked.some(x=>x.id===track.id))picked.push(track);
 }
 if(state)state.textContent="Analisi musicale in corso · 0/"+picked.length+" canzoni…";
 let analysed=0;
 const currentInfo=await decode(current);
 if(generation!==smartRun)return;
 if(!currentInfo){
  if(state)state.textContent="Impossibile analizzare l'MP3 attuale: non invento una compatibilità musicale.";
  return;
 }
 const entries=[];
 // 2 richieste parallele al massimo: evita di saturare la connessione
 // o la RAM del browser quando l'utente possiede centinaia di canzoni.
 let position=0;
 const worker=async()=>{
  while(position<picked.length&&generation===smartRun){
   const index=position++,track=picked[index];
   const info=await decode(track);
   if(generation!==smartRun)return;
   analysed++;
   if(info)entries.push({track,info});
   if(state)state.textContent="Analisi musicale in corso · "+analysed+"/"+picked.length+" canzoni…";
  }
 };
 await Promise.all([worker(),worker()]);
 if(generation!==smartRun)return;
 if(!entries.length){
  if(state)state.textContent="Questi MP3 non permettono l'analisi: la coda originale resta invariata.";
  return;
 }
 const ranked=[],remaining=entries.slice();
 let previous=currentInfo;
 while(remaining.length&&ranked.length<3){
  remaining.sort((x,y)=>smartScore(previous,y.info)-smartScore(previous,x.info));
  const chosen=remaining.shift(),score=smartScore(previous,chosen.info);
  // Avoid recommending incompatible pairs simply to fill three slots.
  if(!Number.isFinite(score)||score<.59)break;
  ranked.push({...chosen,score});
  previous=chosen.info;
 }
 // Se l'utente ha cambiato canzone o playlist, non proporgli una coda vecchia.
 if(app.currentId()!==currentId || window.MusicBoxRoom?.isActive()){
  if(state)state.textContent="La riproduzione è cambiata: premi di nuovo per ricalcolare.";
  return;
 }
 smartSuggested=ranked.map(x=>x.track.id);
 if(!ranked.length){
  if(state)state.textContent="Nessuna coppia sufficientemente armonica in questo gruppo. La coda resta invariata.";
  if(add)add.disabled=true;
  return;
 }
 if(state)state.textContent="Sequenza consigliata · "+entries.length+
  " brani analizzati confrontando tempo, Camelot e note reali (stime).";
 if(list){
  const fragment=document.createDocumentFragment();
  ranked.forEach((x,i)=>{
   const row=document.createElement("li");
   const name=document.createElement("strong");
   name.textContent=(i+1)+". "+String(x.track.title||"Brano");
   const details=document.createElement("small");
   details.textContent=(x.track.artist?x.track.artist+" · ":"")+
     x.info.bpm+" BPM · "+((x.info.camelot?.code?"Camelot "+x.info.camelot.code+" (stima)":keyGuess(x.info.chroma))||"tonalità non disponibile");
   row.append(name,details);fragment.appendChild(row);
  });
  list.replaceChildren(fragment);
 }
 if(add)add.disabled=false;
}

let checkingCurrentAudio=false,verifyRequestedTrackId=null;
async function verifyCurrentAudio(targetId=null){
 const button=$("mixVerifyCurrent"),status=$("mixVerifyStatus");
 if(checkingCurrentAudio)return;
 const app=bridge(),song=app?.allTracks()?.find(t=>t.id===(targetId||app.currentId()));
 if(!song){
  if(status)status.textContent="Riproduci prima il brano che vuoi controllare.";
  return;
 }
 const url=app.mixUrl?.(song)||song.url;
 if(!url){
  if(status)status.textContent="Questo brano non ha una sorgente MP3 verificabile.";
  return;
 }
 const name=String(song.title||"Brano");
 checkingCurrentAudio=true;
 if(button)button.disabled=true;
 if(status)status.textContent="Verifico "+name+": download e decodifica senza avviare la musica…";
 const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),30000);
 let ctx=null;
 try{
  const maxSize=isIOS?16000000:32000000;
  // Un download di prova indipendente non sostituisce o modifica le cache
  // offline di Music Box; evita risultati vecchi quando esiste un MP3 online.
  const fetched=new URL(url,location.href);
  if(fetched.protocol!=="https:"&&fetched.protocol!=="http:")throw Error("Indirizzo MP3 non supportato");
  const trusted=fetched.hostname==="raw.githubusercontent.com"&&
   fetched.pathname.startsWith("/stefanovillaggio8-dot/music-box-brani/");
  if(trusted)fetched.searchParams.set("mb-check","1");
  const response=await fetch(fetched.href,{cache:"no-store",signal:controller.signal});
  if(!response.ok)throw Error("Risposta HTTP "+response.status+": file non disponibile o non raggiungibile");
  const declared=Number(response.headers.get("content-length")||0);
  if(declared>maxSize)throw Error("File troppo grande per il controllo sul dispositivo; non significa che sia corrotto");
  let data;
  if(response.body?.getReader){
   const reader=response.body.getReader(),pieces=[];let total=0;
   while(true){
    const part=await reader.read();
    if(part.done)break;
    total+=part.value.length;
    if(total>maxSize){await reader.cancel();throw Error("File troppo grande per la memoria disponibile per il controllo")}
    pieces.push(part.value);
   }
   data=new Uint8Array(total);let offset=0;
   for(const piece of pieces){data.set(piece,offset);offset+=piece.length}
  }else{
   const buffer=await response.arrayBuffer();
   if(buffer.byteLength>maxSize)throw Error("File troppo grande per il controllo");
   data=new Uint8Array(buffer);
  }
  if(data.length<4096)throw Error("File troppo corto: MP3 incompleto o vuoto");
  const Ctx=window.AudioContext||window.webkitAudioContext;
  if(!Ctx)throw Error("Il browser non permette la verifica della decodifica");
  ctx=new Ctx();
  let decoded;
  try{decoded=await ctx.decodeAudioData(data.buffer.slice(0))}
  catch(_){throw Error("Decodifica fallita: possibile MP3 corrotto, incompleto o formato non supportato")}
  if(!Number.isFinite(decoded.duration)||decoded.duration<5)
   throw Error("Durata audio non valida dopo la decodifica");
  const analysis=analyzeFrames(decoded);
  const expected=Number(song.spotifyDurationMs||0)/1000||Number(song.expectedDurationSec||0);
  const mismatch=expected>20&&Math.abs(decoded.duration-expected)>Math.max(7,expected*.07);
  const recorded=Number(song._mbUltimoErroreAudio||0);
  const report=name+" · "+(data.length/1e6).toFixed(2)+" MB"+
   " · durata "+decoded.duration.toFixed(1)+" s"+
   (expected>20?" (catalogo "+expected.toFixed(1)+" s)":"")+
   ". "+(mismatch?
    "ATTENZIONE: MP3 probabilmente incompleto o versione sbagliata: "+
    Math.round(Math.abs(decoded.duration-expected))+
    " secondi di differenza. Non considerarlo verificato; sostituisci il file con una copia corretta. ":
    "Decodifica riuscita; non sono emerse discrepanze di durata note. ")+
   (analysis.confidentTail?
    "Finale poco musicale o muto rilevato: "+analysis.trailing.toFixed(1)+" s. ":"")+
   (recorded===3?"Il player ha segnalato un errore di decodifica. ":"")+
   "La decodifica da sola non conferma che la registrazione sia quella giusta.";
  if(status)status.textContent=report;
 }catch(error){
  if(status)status.textContent=name+" · verifica non riuscita: "+
   String(error?.message||error||"errore sconosciuto")+
   ". Non sostituire automaticamente l'MP3: controlla la sorgente.";
 }finally{
  clearTimeout(timeout);
  if(ctx)try{await ctx.close()}catch(_){}
  checkingCurrentAudio=false;
  if(button)button.disabled=false;
 }
}
function settingsChanged(){
 saveDspScope();
 try{
  localStorage.setItem("mb.mixStyle",style);
  localStorage.setItem("mb.mixSeconds",String(mixSeconds));
 }catch(e){}
 if(!mixing){plan=null;plannedFor="";dropPrepared()}
 draw();
}
// Both switches call the same state setter. On iPhone the menu button
// may be disabled/hidden, and programmatically clicking it was a no-op.
function setMixEnabled(value,event){
 const requested=Boolean(value);
 if(enabled===requested){draw();return}
 enabled=requested;
 try{localStorage.setItem("mb.djmix",enabled?"on":"off")}catch(e){}
 if(!enabled){window.MusicBoxCompositeMix?.stop?.();cancel();plannedFor="";plan=null;resetMobileFade()}
 else {
  previousId="";plannedFor="";
  // Turning the primary Mix switch on also enables iPhone mixing. The
  // separate iPhone toggle remains available for disabling overlays.
  if(isIOS){
   mobileOverlayEnabled=true;
   try{localStorage.setItem("mb.mixIphone","on")}catch(_){}
   bridge()?.mixEnableAudio?.(event);
  }
  else bridge()?.mixEnableAudio?.(event);
  // Do not pull a multi-megabyte harmonic index in the same tap as play.
  if(!deepIndex)setTimeout(()=>{if(enabled&&!document.hidden)
   loadDeepIndex().catch(()=>{})},isIOS?2200:0);
 }
 draw();
 toast(enabled?"Mix intelligente attivato.":"Mix intelligente disattivato.");
}
function start(){
 // A disabled DJ must not download the entire musical index. Safari's
 // native first MP3 has priority over index parsing and network requests.
 if(enabled){
  if(isIOS)setTimeout(()=>{if(enabled&&!document.hidden)
   loadDeepIndex().catch(()=>{})},3500);
  else loadDeepIndex().catch(()=>{});
 }
 // The cloud batch index grows while music is playing: adopt new analyzed
 // tracks automatically, without reloading the tab or re-downloading MP3s.
 setInterval(()=>{
  if(enabled&&!document.hidden&&
      (!isIOS||!bridge()?.audio?.()||bridge().audio().paused))
    loadDeepIndex(true).catch(()=>{});
 },15*60*1000);
 const btn=$("btnMixIntelligente");
 btn?.addEventListener("click",event=>setMixEnabled(!enabled,event));
 const panel=$("mixPanel");
 $("btnMixSettings")?.addEventListener("click",()=>{
  verifyRequestedTrackId=null;
  const verifyButton=$("mixVerifyCurrent");
  if(verifyButton)verifyButton.textContent="Verifica il brano in ascolto";
  try{bridge()?.closeOther?.()}catch(e){}
  if(panel)panel.hidden=false;
  draw();updateDetails(null,null);
 });
 $("mixClose")?.addEventListener("click",()=>{if(panel)panel.hidden=true});
 panel?.addEventListener("click",e=>{if(e.target===panel)panel.hidden=true});
 $("mixStyle")?.addEventListener("change",e=>{
  if(allowedStyles.has(e.target.value)){style=e.target.value;settingsChanged()}
 });
 $("mixSeconds")?.addEventListener("input",e=>{
  mixSeconds=clamp(Math.round(Number(e.target.value)||6),3,12);
  settingsChanged();
 });
 $("mixDspEffect")?.addEventListener("change",e=>{
  if(dspModes.has(e.target.value)){dspMode=e.target.value;settingsChanged()}
 });
 $("mixDspStrength")?.addEventListener("input",e=>{
  dspStrength=clamp(Number(e.target.value)||0,0,100);settingsChanged();
 });
 for(const [id,key] of [["mixDspBass","bass"],["mixDspMid","mid"],["mixDspTreble","treble"]]){
  $(id)?.addEventListener("input",e=>{
   const val=clamp(Number(e.target.value)||0,-6,6);
   if(key==="bass")dspBass=val;
   else if(key==="mid")dspMid=val;
   else dspTreble=val;
   settingsChanged();
  });
 }
 $("mixToggle")?.addEventListener("click",event=>{
  event.preventDefault();
  event.stopPropagation();
  setMixEnabled(!enabled,event);
 });
 $("mixIphoneToggle")?.addEventListener("click",event=>{
  mobileOverlayEnabled=!mobileOverlayEnabled;
  try{localStorage.setItem("mb.mixIphone",mobileOverlayEnabled?"on":"off")}catch(e){}
  if(!mobileOverlayEnabled)stopMobileMix();
  else if(enabled)bridge()?.mixEnableAudio?.(event);
  draw();
 });
 $("mixCopyDiagnostics")?.addEventListener("click",async()=>{
  const status=$("mixCopyDiagnosticsStatus"),output=$("mixDiagnosticsOutput");
  const snapshot=window.MusicBoxMix?.diagnostics?.()||{};
  const report=JSON.stringify({
   musicBoxVersion:String(bridge()?.librarySnapshot?.()?.version||"non disponibile"),capturedAt:new Date().toISOString(),
   device:navigator.userAgent.slice(0,180),
   ...snapshot
  },null,2);
  // The listener explicitly controls sharing. Never upload diagnostics.
  if(output){output.value=report;output.hidden=true}
  try{
   if(!navigator.clipboard?.writeText)throw Error("Clipboard API unavailable");
   await navigator.clipboard.writeText(report);
   if(status)status.textContent="Diagnosi copiata: incollala in chat per individuare il blocco.";
  }catch(_){
   if(output){output.hidden=false;output.focus();output.select()}
   if(status)status.textContent="Copia non consentita da Safari: tieni premuto sul testo qui sotto e scegli Copia.";
  }
 });
 $("mixSyncLibrary")?.addEventListener("click",async()=>{
  const status=$("mixLibraryStatus"),button=$("mixSyncLibrary");
  if(button)button.disabled=true;
  if(status)status.textContent="Rileggo il catalogo condiviso senza cancellare i brani locali…";
  try{
   const snap=await bridge()?.syncLibrary?.();
   if(!snap)throw Error("Libreria non pronta");
   if(status)status.textContent="Sincronizzazione completata · "+
    snap.visibleCount+" brani in libreria · "+
    (snap.publishedCatalogCount??"?")+" pubblicati · "+
    (snap.cloudAudioCount??0)+" MP3 cloud · "+
    (snap.cloudPendingCount??0)+" link non pronti · "+
    (snap.addedIds?.length||0)+" aggiunti · "+
    (snap.removedIds?.length||0)+" rimossi dall'elenco · "+
    (snap.updatedIds?.length||0)+" titoli aggiornati · "+
    "fonte "+snap.remoteSource+". "+
    (snap.cloudFetchOk===true?"Cloud aggiornato. ":
      "ATTENZIONE: cloud non verificato, questo dispositivo potrebbe mostrare meno brani. ")+
    ((snap.addedIds?.length||0)+(snap.removedIds?.length||0)+(snap.updatedIds?.length||0)===0
      ?"Nessuna differenza tra gli ID prima e dopo. ":"")+
    "Nessun MP3 offline cancellato.";
  }catch(_){
   if(status)status.textContent="Sincronizzazione non riuscita: dati locali conservati.";
  }finally{if(button)button.disabled=false}
 });
 $("mixCopyLibrary")?.addEventListener("click",async()=>{
  const status=$("mixLibraryStatus"),output=$("mixLibraryOutput");
  const info=bridge()?.librarySnapshot?.();
  if(!info){if(status)status.textContent="Libreria non pronta.";return}
  const report=JSON.stringify({capturedAt:new Date().toISOString(),...info},null,2);
  if(output){output.value=report;output.hidden=true}
  try{
   if(!navigator.clipboard?.writeText)throw Error("Clipboard API unavailable");
   await navigator.clipboard.writeText(report);
   if(status)status.textContent="Elenco copiato. Incollalo in chat, poi confrontalo con l'altro dispositivo.";
  }catch(_){
   if(output){output.hidden=false;output.focus();output.select()}
   if(status)status.textContent="Copia bloccata: seleziona e copia il testo qui sotto.";
  }
 });
 $("mixVerifyCurrent")?.addEventListener("click",()=>{verifyCurrentAudio(verifyRequestedTrackId).catch(()=>{});});
 $("mixSmartOrder")?.addEventListener("click",()=>{
  suggestSmartOrder().catch(e=>{
   const status=$("mixSmartStatus");
   if(status)status.textContent="Analisi non disponibile. La coda non è stata cambiata.";
  });
 });
 $("mixSmartAdd")?.addEventListener("click",()=>{
  const added=bridge()?.mixEnqueue?.(smartSuggested)||0;
  if(added){
   const status=$("mixSmartStatus");
   if(status)status.textContent=added+" brani aggiunti in fondo alla coda. Playlist originale invariata.";
   smartSuggested=[];
   const btn=$("mixSmartAdd");if(btn)btn.disabled=true;
   toast("Aggiunti "+added+" brani alla coda in ordine armonico.");
  }
 });
 draw();
 setInterval(()=>{
  try{tick();lastTickFailure=""}
  catch(error){
   lastTickFailure=String(error?.stack||error?.message||error).slice(0,450);
   if(Date.now()-lastTickFailureLoggedAt>8000){
    lastTickFailureLoggedAt=Date.now();
    console.warn("[Music Box DJ] Errore nel ciclo di transizione:",error);
   }
  }
 },isIOS?650:350);
 document.addEventListener("visibilitychange",()=>{
  if(document.hidden){
   // This event still fires when foreground timers are suspended.
   // Restore the native player's uninterrupted background playback.
   stopMobileMix();
   resetMobileFade();
  }else if(enabled){
   plannedFor="";
   if(isIOS&&!deepIndex)setTimeout(()=>{if(enabled&&!document.hidden)
    loadDeepIndex().catch(()=>{})},2200);
   try{tick()}catch(e){}
  }
 });
 window.addEventListener("pageshow",()=>{if(enabled){plannedFor="";try{tick()}catch(e){}}});
}
window.MusicBoxMix={isEnabled:()=>enabled,
 contentCutSafe:(cue,id,toId)=>{
  if(!cue?.structuralBeat&&!cue?.nativeCleanTail)return true;
  const app=bridge(),track=app?.allTracks?.().find(t=>t.id===id),a=track&&deepLookup(track);
  if(!a)return false;
  const lrc=app.mixLyricCues?.(id);
  const from={...a,lastLyricAt:Math.max(Number(a.lastLyricAt)||0,Number(lrc?.last)||0),lyricStarts:[...(a.lyricStarts||[]),...(lrc?.starts||[])]};
  const target=app.allTracks?.().find(t=>t.id===(toId||app.mixNext?.()?.id)),info=target&&deepLookup(target),nextLrc=target&&app.mixLyricCues?.(target.id);
  const to=info&&Number.isFinite(nextLrc?.first)?{...info,firstLyricAt:Math.min(Number.isFinite(info.firstLyricAt)?info.firstLyricAt:Infinity,nextLrc.first)}:info;
  if(!to)return false;
  if(cue.nativeCleanTail)return !!validateNativeCleanTailCue(a.structuralBeatPlans?.[to.sha],cue,from,to,a.duration);
  if(cue.preservedFileTail)return !!validatePreservedFileTailCue(a.structuralBeatPlans?.[to.sha],cue,from,to,a.duration);
  return structuralContentDecision(from,cue).allowed&&incomingContentDecision(to,cue).allowed;
 },
 pauseForOffline:()=>{
  window.MusicBoxCompositeMix?.cancelPreparation?.();
  window.MusicBoxCompositeMix?.stop?.();
  offlineTransferPriority=true;
  try{deepTransferController?.abort()}catch(_){}
  djPlaybackEpoch++;
  for(const ctrl of djFetchControllers)try{ctrl.abort()}catch(_){}
  djFetchControllers.clear();
 },
 resumeAfterOffline:()=>{
  offlineTransferPriority=false;
  if(enabled&&!deepIndex&&!document.hidden)scheduleDeepIndexRetry(1400);
 },
 needsAudioContext:()=>enabled&&mobileOverlayEnabled,
 isAnalyzing:()=>pending.size>0,cancel,naturalEndHandoff,
 deepProgress:()=>({analyzed:deepIndex?.analyzed||0,total:deepIndex?.sourceCount||0}),
 inspectPair:(fromId,toId)=>{
  // Read-only. Never decodes MP3, seeks, enqueues, or starts playback.
  const app=bridge(),tracks=app?.allTracks?.()||[];
  const from=tracks.find(t=>t.id===fromId),to=tracks.find(t=>t.id===toId);
  const info=t=>{
   if(!t)return null;
   const url=String(app?.mixUrl?.(t)||t.url||"");
   return withValidatedVoice(deepLookup(t),cache.get(url));
  };
  const baseA=info(from),baseB=info(to);
  const lrcA=app?.mixLyricCues?.(fromId),lrcB=app?.mixLyricCues?.(toId);
  const a=baseA&&lrcA?{...baseA,lastLyricAt:Math.max(Number(baseA.lastLyricAt)||0,Number(lrcA.last)||0)}:baseA;
  const b=baseB&&lrcB?{...baseB,firstLyricAt:Math.min(Number.isFinite(baseB.firstLyricAt)?baseB.firstLyricAt:Infinity,Number.isFinite(lrcB.first)?lrcB.first:Infinity)}:baseB;
  const compact=(t,m)=>({
   id:t?.id||null,title:t?.title||null,artist:t?.artist||null,
   info:m?{status:"ok",duration:m.duration,bpm:m.bpm,
    beatConfidence:m.beatConfidence,camelot:m.camelot,
    introWave:m.introWave,outroWave:m.outroWave,
    introBeat:m.introBeat,beatAnchor:m.beatAnchor,
    introGroove:m.introGroove,outroGroove:m.outroGroove,
    first:m.first,last:m.last,safeIntroAt:m.safeIntroAt,
    safeOutroAt:m.safeOutroAt,protectedEnding:!!m.protectedEnding,
    lastVoiceAt:m.lastVoiceAt,firstVoiceAt:m.firstVoiceAt,
    lastLyricAt:m.lastLyricAt,firstLyricAt:m.firstLyricAt,
    voiceModel:m.voiceModel,introDrive:m.introDrive,lrcBoundarySource:m.lrcBoundarySource||null}:null
  });
  const reasons=[],notes=a&&b?similarNotes(a,b):null,
    beats=a&&b?grooveAgreement(a,b):null,
    key=a&&b?camelotMatch(a,b):null;
  let cue=null,approved=false,beatCertified=false,vocalSafe=null;
  let platformResults={pc:{allowed:false},iphone:{allowed:false}};
  if(!from||!to)reasons.push("Uno o entrambi i brani non sono presenti nella libreria attiva.");
  else if(!a||!b)reasons.push("Analisi MP3 non disponibile sul dispositivo: nessuna transizione certificata.");
  else if(a.durationMismatch||b.durationMismatch)
   reasons.push("Durata MP3 differente dalla misura: non usare questi punti di transizione.");
  else{
   const duration=Number(a.duration);
   cue=playbackTransition(a,b,duration);
   const musical=!!cue&&musicallyCompatibleOverlay(a,b,cue);
   const pcBeatSafe=!!cue&&desktopBeatPairCertified(a,b,cue);
   const iphoneBeatSafe=!!cue&&iphoneBeatPairCertified(a,b,cue);
   const beatSafe=isIOS?iphoneBeatSafe:pcBeatSafe;
   const quietSafe=!!cue&&iphoneQuietReleaseCertified(a,cue);
   const iosAllowed=!!cue&&musical&&mobileMixAllowed(cue,a,a.lastLyricAt)&&
    iphoneBeatSafe&&quietSafe;
   const pcAllowed=!!cue&&musical&&pcBeatSafe;
   const nativeSafe=isIOS?iosAllowed:pcAllowed;
   const measurableBeat=!!cue&&["beat","snap"].includes(cue.kind)&&
    (cue.measuredFullBeat||cue.measuredBeatBridge||cue.instrumentalBeatBridge||
     cue.verifiedHarmonicBridge||cue.rhythmicGridJoin||cue.strongBeatBridge)&&
    !cue.pulseUnderlay&&!cue.continuityFallback;
   platformResults={pc:{allowed:pcAllowed,beatCertified:!!(pcAllowed&&pcBeatSafe&&measurableBeat)},
    iphone:{allowed:iosAllowed,beatCertified:!!(iosAllowed&&iphoneBeatSafe&&measurableBeat)}};
   approved=Boolean(musical&&nativeSafe);
   beatCertified=Boolean(approved&&beatSafe&&quietSafe&&
    ["beat","snap"].includes(cue?.kind)&&
    (cue.measuredFullBeat||cue.measuredBeatBridge||cue.instrumentalBeatBridge||
      cue.verifiedHarmonicBridge||cue.rhythmicGridJoin||cue.strongBeatBridge)&&
    !cue.pulseUnderlay&&!cue.continuityFallback);
   if(!cue)reasons.push("Nessuna finestra musicale sicura: fallback senza mix forzato.");
   else if(!musical)reasons.push("Il confine reale fra finale e intro non supera il controllo musicale.");
   else if(!nativeSafe)reasons.push(isIOS?
    "Vincoli WebAudio/Safari o sicurezza vocale non soddisfatti.":
    "Beat, fase o sicurezza del finale insufficienti per il motore desktop.");
   else if(beatCertified)reasons.push("Beat e finestra ritmica certificati: resta necessaria la prova audio reale.");
   else if(cue.independentLowBand===true)
    reasons.push("Colpi PCM allineati: solo bassi filtrati, volume <=9%, finale originale intatto. NON è beatmatch certificato.");
   else reasons.push("Raccordo consentito ma NON certificato come beatmatch.");
   if(cue){
    if(cue.structuralBeat){
     vocalSafe=cue.structuralEvidence?.outgoingVocalTail?.clear===true;
     reasons.push("Uscita protetta da evidenza vocale locale: confine stimato, non annotato manualmente.");
    }else{
    const voiceEnd=Number.isFinite(a.lastVoiceAt)?a.lastVoiceAt:
      Number.isFinite(a.lastLyricAt)?a.lastLyricAt+4:null;
    vocalSafe=cue.preserveTail===true?null:
     voiceEnd===null?null:
      cue.kind==="cut"||cue.begin>=voiceEnd+
       (Number.isFinite(a.lastVoiceAt)?1.1:0);
    if(vocalSafe===false)reasons.push("ATTENZIONE: punto del mix vicino a una frase vocale misurata.");
    if(cue.preserveTail===true)reasons.push("Il piano preserva la coda originale: test acustico ancora necessario.");
    }
   }else vocalSafe=true;
  }
  const plan=cue?{
   kind:cue.kind,begin:cue.begin,end:cue.end,fade:cue.fade,
   entry:cue.entry,tempo:cue.tempo,score:cue.score,
   grooveScore:cue.grooveScore,beatGridScore:cue.beatGridScore,
   beatPeriod:cue.beatPeriod,beatAnchor:cue.beatAnchor,
   nextBeat:cue.nextBeat,protectedTail:!!cue.preserveTail,
   measuredBeatBridge:!!cue.measuredBeatBridge,
   measuredFullBeat:!!cue.measuredFullBeat,structuralBeat:!!cue.structuralBeat,metricalRhythmic:!!cue.metricalRhythmic,nativeCleanTail:cue.nativeCleanTail===true,
   nativeOriginalReturn:cue.nativeOriginalReturn===true,metricalPickupWindow:cue.metricalPickupWindow===true,
   instrumentalBeatBridge:!!cue.instrumentalBeatBridge,
   rhythmicGridJoin:!!cue.rhythmicGridJoin,
   independentLowBand:!!cue.independentLowBand,
   independentOnsetScore:cue.independentOnsetScore??null,
   independentOnsetLagMs:cue.independentOnsetLagMs??null,
   underlayVolume:cue.underlayVolume??null,
   quietCertified:!!cue.quietCertified,
   mobileSilentBridge:!!cue.mobileSilentBridge}:null;
  const point=(at,label,evidence)=>{
   const n=Number(at);
   if(at===null||at===undefined||!Number.isFinite(n)||n<0)return null;
   return {at:Math.round(n*100)/100,label,evidence,
    selected:!!(approved&&cue&&Math.abs(n-cue.begin)<.16)};
  };
  const points=[
   point(a?.dropRelease?.lastImpactAt,"Ultimo colpo musicale","audio misurato"),
   point(a?.dropRelease?.releaseAt,"Inizio del decadimento","audio misurato"),
   point(a?.beatAnchor,"Beat finale stimato","griglia audio"),
   point(a?.safeOutroAt,"Finale quieto verificato","energia audio"),
   point(cue?.begin,"Inizio del piano di mix","motore Smart Mix")
  ].filter(Boolean).sort((x,y)=>x.at-y.at);
  const intros=[
   point(b?.safeIntroAt,"Intro stimata","analisi energetica automatica"),
   point(b?.introBeat,"Primo beat intro","griglia audio"),
   point(cue?.entry,"Entrata del piano","motore Smart Mix")
  ].filter(Boolean).sort((x,y)=>x.at-y.at);
  return {source:"musicbox-engine",device:isIOS?"iphone":"pc",
   from:compact(from,a),to:compact(to,b),
   cue:plan,approved,certified:beatCertified,beatCertified,
   actual:false,vocalSafe,platformResults,
   tempoGap:a&&b?bpmGap(a,b):null,groove:beats,
   camelotFit:key?.score??null,
   harmonicBoundary:notes?{focused:notes.focused,phrase:notes.phrase,
    matches:notes.matches}:null,candidatePoints:points,introPoints:intros,reasons};
 },
 diagnostics:()=>{
  const app=bridge(),audio=app?.audio?.(),id=app?.currentId?.(),next=app?.mixNext?.();
  const track=app?.allTracks?.()?.find(t=>t.id===id);
  const url=track&&(app?.mixUrl?.(track)||track.url);
  const a=url&&(cache.get(String(url))||deepLookup(track));
  const points=liveOutro?.audio===audio?liveOutro.samples:[];
  return {
   enabled,isIOS,current:id,next:next?.id||null,
   playerPaused:audio?.paused??null,
   playerReadyState:audio?.readyState??null,
   playerErrorCode:audio?.error?.code??null,
   playbackTime:Number.isFinite(audio?.currentTime)?Math.round(audio.currentTime*10)/10:null,
   bufferedAhead:(()=>{
    if(!audio)return null;
    let ahead=0;
    try{for(let i=0;i<audio.buffered.length;i++)
     if(audio.buffered.start(i)<=audio.currentTime+.5&&
        audio.buffered.end(i)>=audio.currentTime)
      ahead=Math.max(ahead,audio.buffered.end(i)-audio.currentTime);
    }catch(_){}
    return Math.round(ahead*10)/10;
   })(),
   deepIndexLoaded:!!deepIndex,tempoIndexQuality:djTempoIndexQuality(),
   offlineTransferPriority,
   audioContextState:app?.mixRunningContext?.()?.state||"not-running",
   remaining:Number.isFinite(audio?.duration)?Math.round((audio.duration-audio.currentTime)*10)/10:null,
   analysisReady:!!a,deepIndexed:!!deepLookup(track),
   analysisDuration:a?.duration??null,lastAudible:a?.last??null,
   lastLyricAt:app?.mixLyricCues?.(id)?.last??null,
   lastVoiceAt:a?.lastVoiceAt??null,
   dropRelease:a?.dropRelease||null,softOutro:a?.softOutro||null,
   confidentTail:!!a?.confidentTail,
   // These fields expose planned vs actually started overlaps separately.
   shuffleState:app?.mixShuffleSelection?.()||null,
   plannedCue:plan?{
    kind:plan.kind,begin:plan.begin,end:plan.end,fade:plan.fade,
    entry:plan.entry,beatAnchor:plan.beatAnchor,nextBeat:plan.nextBeat,
    beatPeriod:plan.beatPeriod,quietCertified:!!plan.quietCertified,
    independentLowBand:!!plan.independentLowBand,
    independentOnsetScore:plan.independentOnsetScore??null,
    underlayVolume:plan.underlayVolume??null,
    measuredBeatBridge:!!plan.measuredBeatBridge,nativeCleanTail:plan.nativeCleanTail===true,
    protectedTail:!!plan.preserveTail}:null,
   liveTransition:active&&active.at>0?{
    device:"pc",fromId:active.fromId,toId:active.track?.id||null,
    kind:active.kind,nativeCleanTail:active.nativeCleanTail===true,started:true,actualAt:active.original?.currentTime,
    incomingAt:active.upcoming?.currentTime,
    elapsed:Math.max(0,(performance.now()-active.at)/1000),
    fade:active.fade,handingOff:!!active.handingOff}:
    mobileActive?{
     device:"iphone",fromId:mobileActive.fromId,
     toId:mobileActive.track?.id||null,
     kind:mobileActive.snap?"snap":"overlay",started:true,
     actualAt:mobileActive.old?.currentTime,
     incomingAt:Math.max(0,mobilePlayedSeconds(mobileActive)),
     fade:Math.max(0,mobileActive.end-mobileActive.audioStartedAt),
     handingOff:!!mobileActive.handingOff}:null,
   plannedKind:plan?.kind||null,plannedBegin:plan?.begin??null,
   planWaitingAnalysis:!!lastPlanMissing,planRetryCount,
   planRetryInMs:lastPlanMissing?Math.max(0,planRetryAt-Date.now()):null,
   lastTickFailure,
   instrumentalBeatBridge:!!plan?.instrumentalBeatBridge,
   measuredBeatBridge:!!plan?.measuredBeatBridge,
   pulseUnderlay:!!plan?.pulseUnderlay,
   mobileMixLastBlocker,mobileMixLastStartedAt,
   certifiedQuietAlternative:!!plan?.neutralRelease,
   mobileSilentBridge:!!plan?.mobileSilentBridge,
   mobileSilentBridgeReserved:!!(isIOS&&next&&audio&&
    reserveMobileSilentBridge(plan,a,app?.mixLyricCues?.(id)?.last,
     mobileIntroClips.has(String(app?.mixUrl?.(next)||next.url)),
     app?.mixRunningContext?.()?.state==="running",audio.currentTime)),
   measuredPostludeBridge:!!plan?.measuredPostludeBridge,
   measuredFinalImpact:!!plan?.measuredFinalImpact,
   finalImpactAt:Number.isFinite(plan?.finalImpactAt)?plan.finalImpactAt:null,
   shuffleSearch:shuffleLastDecision&&shuffleLastDecision.outgoing===id?
    shuffleLastDecision:null,
   shuffleBusy,
   previewReady:!!prepared?.ready,previewFailed:!!prepared?.failed,
   prebufferIntroAt:prepared?.naturalEntry??null,
   prebufferSeekReady:prepared?.seekReady??null,
   prebufferSafeForNaturalEOF:prepared?.eofSafe??null,
   prebufferPlaybackTime:Number.isFinite(prepared?.audio?.currentTime)?
    Math.round(prepared.audio.currentTime*100)/100:null,
   earlyHandoffPending:naturalEndHandoff.inFlight===id,
   mobileClipReady:!!(next&&mobileIntroClips.has(String(app?.mixUrl?.(next)||next.url))),
   mobileClipFailure:mobileClipFailure?.source===String(app?.mixUrl?.(next)||next?.url)?
    mobileClipFailure.reason:null,mobileClipMetrics:{...mobileClipMetrics},
   previewMatches:!!(prepared&&prepared.id===next?.id&&prepared.fromId===id),
   liveSampleCount:points.length,liveContext:liveOutro?.ctx?.state||"unsupported",
   liveRms:points.at(-1)?.rms??null,
   liveQuietEligible:liveQuietOutroReady(points,
    audio?.duration,audio?.currentTime,app?.mixLyricCues?.(id)?.last,a?.lastVoiceAt)
  };
 },

 verifyTrack:(id)=>{
  const app=bridge(),exists=app?.allTracks()?.some(t=>t.id===id);
  const panel=$("mixPanel");
  if(!exists||!panel)return false;
  verifyRequestedTrackId=id;
  const verifyButton=$("mixVerifyCurrent");
  if(verifyButton)verifyButton.textContent="Ripeti verifica MP3 selezionato";
  try{app.closeOther?.()}catch(e){}
  panel.hidden=false;
  try{app.syncScroll?.()}catch(e){}
  verifyCurrentAudio(id).catch(()=>{});
  return true;
 },
  // Taglia SOLO un'introduzione effettivamente muta già verificata.
  // Non aspettare la fine della precedente se il player ne ha i dati pronti.
  introStart:(id)=>{
   // Turning DJ Mix OFF must also disable previously measured intro skips.
   // Otherwise the player still behaved like Mix was active on iPhone.
   if(!enabled)return 0;
   const app=bridge(),track=app?.allTracks()?.find(t=>t.id===id);
   if(!track)return 0;
   const source=app.mixUrl?.(track)||track.url;
   const measured=deepLookup(track)||cache.get(String(source));
   // Skip only verified digital silence; preserve low-volume instruments.
   return musicalIntroEntry(measured);
  },
 onSeek:(reason)=>{
  if(typeof window!=="undefined"&&window.MusicBoxCompositeMix?.onSeek?.(reason,bridge()?.audio?.()))return;
  // Never start a competing MP3 decode while the user is skipping.
  // Explicit and native seeking events fire for the SAME action; cancel
  // the old DJ work only once, then leave the actual player alone.
  const target=bridge()?.currentId?.();
  if(reason!=="user"&&
    ((active?.handingOff&&active.track.id===target)||
     (mobileActive?.handingOff&&mobileActive.track.id===target)))return;
  const now=Date.now();
  seekRecoveryUntil=now+1600;
  if(lastSeekCancelledTrack===target&&now-lastSeekCancelledAt<350)return;
  lastSeekCancelledAt=now;
  lastSeekCancelledTrack=target;
  abortObsoleteDJWork();cancel();plan=null;plannedFor="";previousId="";
  planEpoch++;planRetryAt=0;planRetryCount=0;lastPlanMissing=false;
  shuffleGeneration++;shuffleBusy=false;shuffleRunFor="";
 },
 onLibraryChange:(change)=>{
  // A new playable MP3 or a playlist edit must reopen candidate search for
  // the CURRENT song. Preserve the actual playback and manually queued items.
  const added=[...(Array.isArray(change?.addedIds)?change.addedIds:[]),
   ...(Array.isArray(change?.changedIds)?change.changedIds:[])];
  recentLibraryIds=[...new Set([...added,...recentLibraryIds])].slice(0,32);
  if(change?.profile&&deepPendingScope!==String(change.profile)){
   pendingDeepTrackIds.clear();deepPendingScope=String(change.profile);
  }
  for(const id of added)pendingDeepTrackIds.add(id);
  for(const id of change?.removedIds||[])pendingDeepTrackIds.delete(id);
  deepRefreshNeeded=pendingDeepTrackIds.size>0;
  shuffleGeneration++;shuffleBusy=false;shuffleRunFor="";
  shuffleRetryAt=0;shuffleAttempts=0;shuffleLastDecision=null;
  if(!mixing&&!active&&!mobileActive){
    plannedFor="";plan=null;planEpoch++;
    planRetryAt=0;planRetryCount=0;lastPlanMissing=false;
  }
 },
 onTrackChange:(id)=>{
  // The previously adopted EQ graph may still own the outgoing media
  // element. Dispose only after the old song is no longer the main audio.
  setTimeout(cleanupDesktopDsp,900);
  abortObsoleteDJWork();
  // Immediately invalidate pending shuffle work on EACH song change.
  // A previous catalog fetch must not disable the next DJ transition.
  shuffleGeneration++;shuffleBusy=false;shuffleRetryAt=0;shuffleAttempts=0;
  shuffleRunFor="";shuffleLastDecision=null;
  quietHandoffFor="";plannedFor="";plan=null;
  planEpoch++;planRetryAt=0;planRetryCount=0;lastPlanMissing=false;
  if(mobileActive&&!(mobileActive.handingOff&&mobileActive.track.id===id))stopMobileMix();
  if(active&&!(active.handingOff&&active.track.id===id))cancel();
 },
 openSettings:()=>{const p=$("mixPanel");if(p)p.hidden=false}};
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",start,{once:true});else start();
})();
