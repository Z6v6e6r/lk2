package ru.padlhub.app;
import org.junit.Test;
import static org.junit.Assert.*;
import static ru.padlhub.app.AndroidGameJoinSessionTest.*;
import static ru.padlhub.app.AndroidSessionPolicy.*;
import static ru.padlhub.app.AndroidSessionEngine.*;
import java.util.*;
import java.nio.charset.StandardCharsets;
public class AndroidMonthlyPurchaseSessionTest {
 static final String PATH=ROOT+"/subscription-purchase-operations";
 static final String CONSENT="{\"offerId\":\""+AndroidMonthlyPurchaseRequest.OFFER+"\",\"expectedRevision\":\"sha256:"+String.join("",Collections.nCopies(64,"a"))+"\",\"amountMinor\":100000,\"currency\":\"RUB\"}";
 private static final String DISPLAY = ROOT + "/customer-displays";
 private static final String ISSUE = "{\"action\":\"issue\",\"operationId\":\""+GAME+"\"}";
 private static final String CONFIRM = "{\"action\":\"confirm\",\"receiptId\":\""+GAME+"\",\"templateCode\":\"PAID\",\"locale\":\"ru-RU\"}";
 private static Map<String,String> displayHeaders() {
   Map<String,String> h = headers();
   h.put("content-type","application/json");
   h.put("x-app-platform","android");
   h.put("x-correlation-id",SUBSCRIPTION);
   return h;
 }
 @Test public void displayOnlyPermitsTwoFixedBodies() throws Exception {
   for (String body : Arrays.asList(ISSUE,CONFIRM)) {
     Request request = policy().request(DISPLAY,"POST",displayHeaders(),body);
     assertEquals(Operation.API,request.operation);
     assertEquals("android",request.headers.get("x-app-platform"));
     assertEquals(body,new String(request.body,StandardCharsets.UTF_8));
   }
   for (String body : Arrays.asList(CONSENT,null,ISSUE+"\n",ISSUE.replace(GAME,"bad"),
        ISSUE.replace("}",",\"operationId\":\""+GAME+"\"}"),CONFIRM.replace("PAID","UNKNOWN"),
        CONFIRM.replace("ru-RU","en-US"),String.join("",Collections.nCopies(1025,"x"))))
     rejected(()->policy().request(DISPLAY,"POST",displayHeaders(),body));
   for (String suffix : Arrays.asList("?","?account=x","#x","/","/other"))
     rejected(()->policy().request(DISPLAY+suffix,"POST",displayHeaders(),ISSUE));
   for (String name : Arrays.asList("authorization","cookie","idempotency-key","x-session-intent","content-type","x-app-platform")) {
     Map<String,String> h = displayHeaders();
     h.put(name,"invalid");
     rejected(()->policy().request(DISPLAY,"POST",h,ISSUE));
   }
   rejected(()->policy().requestBinary(DISPLAY,"POST",displayHeaders(),ISSUE.getBytes(StandardCharsets.UTF_8)));
   rejected(()->policy().request(DISPLAY,"GET",displayHeaders(),null));
 }
 @Test public void displayNeverHoldsLifecycleMonitorOrClearsSessionOnDenial() throws Exception {
   List<Request> sent = new ArrayList<>();
   AndroidProfileRefreshSessionTest.MemoryStore store = new AndroidProfileRefreshSessionTest.MemoryStore();
   AndroidSessionEngine[] target = new AndroidSessionEngine[1];
   AndroidSessionEngine engine = new AndroidSessionEngine(policy(),store,r->{
     if (r.operation == Operation.VERIFY)
       return AndroidProfileRefreshSessionTest.session(AndroidProfileRefreshSessionTest.REFRESH);
     assertFalse(Thread.holdsLock(target[0]));
     sent.add(r);
     return new Response(401,Collections.emptyMap(),Collections.emptyList(),"{}".getBytes(StandardCharsets.UTF_8));
   },null,new AndroidProfileRefreshSessionTest.TestClock());
   target[0] = engine;
   engine.request(AndroidProfileRefreshSessionTest.VERIFY,"POST",AndroidProfileRefreshSessionTest.headers(),
       AndroidProfileRefreshSessionTest.VERIFY_BODY);
   NativeAccess access = engine.nativeAccess();
   Map<String,String> h = displayHeaders();
   h.put("authorization",access.bearer);
   long deadline = System.nanoTime() + 3000000000L;
   rejected(()->engine.request(DISPLAY,"POST",h,ISSUE));
   rejected(()->engine.reportDisplay(access,displayHeaders(),ISSUE,deadline));
   rejected(()->engine.reportDisplay(access,h,ISSUE,System.nanoTime()));
   assertEquals(401,engine.reportDisplay(access,h,ISSUE,deadline).status);
   engine.requireNativeAccess(access);
   assertNotNull(store.value);
   store.clear();
   try { engine.reportDisplay(access,h,CONFIRM,deadline); fail(); }
   catch (Failure expected) { assertEquals("NATIVE_OPERATION_CANCELLED",expected.code); }
   assertEquals(1,sent.size());
 }
 @Test public void sixResourcesPreserveOriginalConsentAndKey()throws Exception{
  List<Request> sent=new ArrayList<>();AndroidSessionEngine e=new AndroidSessionEngine(policy(),new MemoryStore(),r->{sent.add(r);return new Response(200,Collections.emptyMap(),Collections.emptyList(),"{}".getBytes(StandardCharsets.UTF_8));});
  Map<String,String> read=headers();read.remove("idempotency-key");e.request(PATH+"/capability","GET",read,null);
  e.request(PATH+"/quote","POST",headers(),"{\"offerId\":\""+AndroidMonthlyPurchaseRequest.OFFER+"\"}");e.request(PATH,"POST",headers(),CONSENT);e.request(PATH+"/by-key","GET",headers(),null);
  e.request(PATH+"/"+KEY+"/reconcile","POST",headers(),"{}");e.request(PATH+"/"+KEY+"/payment-launch","POST",headers(),"{}");
  assertEquals(6,sent.size());assertEquals(CONSENT,new String(sent.get(2).body,StandardCharsets.UTF_8));assertEquals(KEY,sent.get(5).headers.get("idempotency-key"));
 }
 @Test public void deniesAlternateBodyAndProviderTargets()throws Exception{
  for(String body:Arrays.asList("{}",CONSENT.replace("100000","0"),CONSENT.replace("100000","true"),CONSENT.replace("100000","1.5"),CONSENT.replace("}",",\"clientId\":\"provider\"}"),CONSENT.replace("}",",\"amountMinor\":1}")))rejected(()->policy().request(PATH,"POST",headers(),body));
  for(String suffix:Arrays.asList("?clientId=x","/../games","/unknown","/"+KEY+"/reconcile?key=x"))rejected(()->policy().request(PATH+suffix,"POST",headers(),CONSENT));
 }
 @Test public void httpAndNetworkNeverRetryPayment()throws Exception{
  for(int status:new int[]{401,503,0}){List<Request> sent=new ArrayList<>();AndroidSessionEngine e=new AndroidSessionEngine(policy(),new MemoryStore(),r->{sent.add(r);if(status==0)throw new Failure("NATIVE_NETWORK_UNAVAILABLE");return new Response(status,Collections.emptyMap(),Collections.emptyList(),"{}".getBytes(StandardCharsets.UTF_8));});try{assertEquals(status,e.request(PATH,"POST",headers(),CONSENT).status);}catch(Failure x){assertEquals(0,status);}assertEquals(1,sent.size());}
 }
 @Test public void missingSessionAndPendingLogoutNeverDispatch()throws Exception{
  MemoryStore store=new MemoryStore();store.value=store.value.journal(null,KEY);List<Request> sent=new ArrayList<>();AndroidSessionEngine e=new AndroidSessionEngine(policy(),store,r->{sent.add(r);throw new Failure("UNEXPECTED");});assertEquals(401,e.request(PATH,"POST",headers(),CONSENT).status);store.clear();assertEquals(401,e.request(PATH,"POST",headers(),CONSENT).status);assertEquals(0,sent.size());
 }
 @Test public void bankLaunchOnlyBuildsFixedPadlHubFragment()throws Exception{
  String code=GAME+"."+String.join("",Collections.nCopies(64,"a"));assertEquals("https://lk2.padlhub.su/user/api/v1/subscription-payment-launch#operationId="+KEY+"&launchCode="+code,AndroidMonthlyPurchaseRequest.launchUrl("https://lk2.padlhub.su",KEY,code));
  for(String bad:Arrays.asList(code+"\n",code+"&url=https://foreign.invalid","https://bank.example/pay"))rejected(()->AndroidMonthlyPurchaseRequest.launchUrl("https://lk2.padlhub.su",KEY,bad));
 }
}
