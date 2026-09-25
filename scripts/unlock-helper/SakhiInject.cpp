// SakhiInject — the native half of remote unlock.
//
// Why native, and separate from SakhiUnlock (the .NET service):
//
// A locked Windows session runs LogonUI on the secure desktop
// `WinSta0\Winlogon`, and only a LocalSystem process in the console session
// may type into it. The service (SakhiUnlock.exe, managed .NET) creates that
// process for us — but a *managed* process cannot initialise on the locked
// interactive session: the CLR pulls in user32, whose DllMain fails to attach
// to the window station there, and the process dies at load with
// ERROR_DLL_INIT_FAILED before a single line of C# runs. A *native* process
// has no CLR and loads fine. So this tiny native exe is the child the service
// launches onto Winlogon.
//
// What it does, given `method` and `secret` on stdin:
//   1. attach its thread to the Winlogon desktop,
//   2. steer the lock screen to the PIN or Password tile (Sign-in options ->
//      the tile) using UI Automation — because after a fingerprint sign-in the
//      screen shows the fingerprint prompt, which has no field to type into,
//   3. type the secret and, if still locked, press Enter.
//
// The secret is only ever in this process's memory and on the inherited stdin
// pipe. It is never written to disk. The log records steps only.
//
// Build: g++ SakhiInject.cpp -o SakhiInject.exe -lole32 -loleaut32 -luser32 -static -O2 -s

#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0601
#include <windows.h>
#include <objbase.h>
#include <oleauto.h>
#include <cstdio>
#include <string>
#include <vector>
#include <algorithm>

// ── logging (steps only, never the secret) ────────────────────────────────
static void logline(const std::string& s) {
  const char* pd = getenv("ProgramData");
  std::string path = (pd && *pd ? std::string(pd) : "C:\\ProgramData") + "\\Sakhi\\unlock.log";
  FILE* f = fopen(path.c_str(), "a");
  if (!f) return;
  SYSTEMTIME t; GetLocalTime(&t);
  fprintf(f, "%02d:%02d:%02d.%03d [inject-native] %s\r\n", t.wHour, t.wMinute, t.wSecond, t.wMilliseconds, s.c_str());
  fclose(f);
}

// ── minimal UI Automation COM binding ─────────────────────────────────────
// Only the vtable slots actually called carry real signatures; the earlier
// ones are placeholders that hold their position and are never invoked.
struct IUIAutomationElement;
struct IUIAutomationElementArray;
struct IUIAutomationCondition : public IUnknown {};

struct IUIAutomation : public IUnknown {
  virtual HRESULT STDMETHODCALLTYPE s3() = 0;
  virtual HRESULT STDMETHODCALLTYPE s4() = 0;
  virtual HRESULT STDMETHODCALLTYPE GetRootElement(IUIAutomationElement**) = 0;
  virtual HRESULT STDMETHODCALLTYPE s6() = 0;  virtual HRESULT STDMETHODCALLTYPE s7() = 0;
  virtual HRESULT STDMETHODCALLTYPE s8() = 0;  virtual HRESULT STDMETHODCALLTYPE s9() = 0;
  virtual HRESULT STDMETHODCALLTYPE s10() = 0; virtual HRESULT STDMETHODCALLTYPE s11() = 0;
  virtual HRESULT STDMETHODCALLTYPE s12() = 0; virtual HRESULT STDMETHODCALLTYPE s13() = 0;
  virtual HRESULT STDMETHODCALLTYPE s14() = 0; virtual HRESULT STDMETHODCALLTYPE s15() = 0;
  virtual HRESULT STDMETHODCALLTYPE s16() = 0; virtual HRESULT STDMETHODCALLTYPE s17() = 0;
  virtual HRESULT STDMETHODCALLTYPE s18() = 0; virtual HRESULT STDMETHODCALLTYPE s19() = 0;
  virtual HRESULT STDMETHODCALLTYPE s20() = 0;
  virtual HRESULT STDMETHODCALLTYPE CreateTrueCondition(IUIAutomationCondition**) = 0;
};

struct IUIAutomationElement : public IUnknown {
  virtual HRESULT STDMETHODCALLTYPE SetFocus() = 0;
  virtual HRESULT STDMETHODCALLTYPE e2() = 0;
  virtual HRESULT STDMETHODCALLTYPE e3() = 0;
  virtual HRESULT STDMETHODCALLTYPE FindAll(int scope, IUIAutomationCondition* cond, IUIAutomationElementArray** found) = 0;
  virtual HRESULT STDMETHODCALLTYPE e5() = 0;  virtual HRESULT STDMETHODCALLTYPE e6() = 0;
  virtual HRESULT STDMETHODCALLTYPE e7() = 0;
  virtual HRESULT STDMETHODCALLTYPE GetCurrentPropertyValue(int propertyId, VARIANT* value) = 0;
  virtual HRESULT STDMETHODCALLTYPE e9() = 0;  virtual HRESULT STDMETHODCALLTYPE e10() = 0;
  virtual HRESULT STDMETHODCALLTYPE e11() = 0; virtual HRESULT STDMETHODCALLTYPE e12() = 0;
  virtual HRESULT STDMETHODCALLTYPE e13() = 0;
  virtual HRESULT STDMETHODCALLTYPE GetCurrentPattern(int patternId, IUnknown** patternObject) = 0;
};

struct IUIAutomationElementArray : public IUnknown {
  virtual HRESULT STDMETHODCALLTYPE get_Length(int* length) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetElement(int index, IUIAutomationElement** element) = 0;
};

struct IUIAutomationInvokePattern : public IUnknown {
  virtual HRESULT STDMETHODCALLTYPE Invoke() = 0;
};
struct IUIAutomationSelectionItemPattern : public IUnknown {
  virtual HRESULT STDMETHODCALLTYPE Select() = 0;
};

static const GUID CLSID_CUIAutomation = { 0xff48dba4,0x60ef,0x4201,{0xaa,0x87,0x54,0x10,0x3e,0xef,0x59,0x4e} };
static const GUID IID_IUIAutomation  = { 0x30cbe57d,0xd9d0,0x452a,{0xab,0x13,0x7a,0xc5,0xac,0x48,0x25,0x6e} };
static const GUID IID_IUIAutomationInvokePattern        = { 0xfb377fbe,0x8ea6,0x46d5,{0x9c,0x73,0x64,0x99,0x64,0x2d,0x30,0x59} };
static const GUID IID_IUIAutomationSelectionItemPattern = { 0xa8efa66a,0x0fda,0x421a,{0x91,0x94,0x38,0x02,0x1f,0x35,0x78,0xea} };

enum { TreeScope_Descendants = 4 };
enum { P_ControlType = 30003, P_Name = 30005, P_AutomationId = 30011, P_ClassName = 30012, P_IsOffscreen = 30022 };
enum { CT_Button = 50000, CT_Edit = 50004, CT_ListItem = 50007 };
enum { Pat_Invoke = 10000, Pat_SelectionItem = 10010 };

static IUIAutomation* g_auto = NULL;

static std::string toUtf8(BSTR b) {
  if (!b) return "";
  int len = WideCharToMultiByte(CP_UTF8, 0, b, -1, NULL, 0, NULL, NULL);
  if (len <= 1) return "";
  std::string r(len - 1, '\0');
  WideCharToMultiByte(CP_UTF8, 0, b, -1, &r[0], len, NULL, NULL);
  return r;
}
static std::string lower(std::string s) { std::transform(s.begin(), s.end(), s.begin(), ::tolower); return s; }

struct El {
  IUIAutomationElement* e;
  std::string name, id, cls; int type; bool off;
};

static std::string propStr(IUIAutomationElement* e, int p) {
  VARIANT v; VariantInit(&v);
  std::string r;
  if (e->GetCurrentPropertyValue(p, &v) == S_OK && v.vt == VT_BSTR) r = toUtf8(v.bstrVal);
  VariantClear(&v); return r;
}
static int propInt(IUIAutomationElement* e, int p) {
  VARIANT v; VariantInit(&v); int r = 0;
  if (e->GetCurrentPropertyValue(p, &v) == S_OK && v.vt == VT_I4) r = v.lVal;
  VariantClear(&v); return r;
}
static bool propBool(IUIAutomationElement* e, int p) {
  VARIANT v; VariantInit(&v); bool r = false;
  if (e->GetCurrentPropertyValue(p, &v) == S_OK && v.vt == VT_BOOL) r = (v.boolVal != VARIANT_FALSE);
  VariantClear(&v); return r;
}

// Snapshot every visible element on the current desktop's UIA tree.
static std::vector<El> allElements() {
  std::vector<El> out;
  if (!g_auto) return out;
  IUIAutomationElement* root = NULL;
  if (g_auto->GetRootElement(&root) != S_OK || !root) return out;
  IUIAutomationCondition* cond = NULL;
  if (g_auto->CreateTrueCondition(&cond) != S_OK) { root->Release(); return out; }
  IUIAutomationElementArray* arr = NULL;
  if (root->FindAll(TreeScope_Descendants, cond, &arr) == S_OK && arr) {
    int n = 0; arr->get_Length(&n);
    for (int i = 0; i < n; i++) {
      IUIAutomationElement* e = NULL;
      if (arr->GetElement(i, &e) == S_OK && e) {
        El el; el.e = e;
        el.name = propStr(e, P_Name); el.id = propStr(e, P_AutomationId); el.cls = propStr(e, P_ClassName);
        el.type = propInt(e, P_ControlType); el.off = propBool(e, P_IsOffscreen);
        out.push_back(el);
      }
    }
    arr->Release();
  }
  cond->Release(); root->Release();
  return out;
}
static void freeAll(std::vector<El>& v) { for (size_t i = 0; i < v.size(); i++) v[i].e->Release(); v.clear(); }

static bool invoke(IUIAutomationElement* e) {
  IUnknown* p = NULL;
  if (e->GetCurrentPattern(Pat_Invoke, &p) == S_OK && p) {
    IUIAutomationInvokePattern* ip = NULL;
    if (p->QueryInterface(IID_IUIAutomationInvokePattern, (void**)&ip) == S_OK && ip) {
      HRESULT hr = ip->Invoke(); ip->Release(); p->Release();
      return hr == S_OK;
    }
    p->Release();
  }
  if (e->GetCurrentPattern(Pat_SelectionItem, &p) == S_OK && p) {
    IUIAutomationSelectionItemPattern* sp = NULL;
    if (p->QueryInterface(IID_IUIAutomationSelectionItemPattern, (void**)&sp) == S_OK && sp) {
      HRESULT hr = sp->Select(); sp->Release(); p->Release();
      return hr == S_OK;
    }
    p->Release();
  }
  return false;
}

// ── keyboard ───────────────────────────────────────────────────────────────
static void sendVirtual(WORD vk) {
  INPUT in[2]; ZeroMemory(in, sizeof(in));
  in[0].type = INPUT_KEYBOARD; in[0].ki.wVk = vk;
  in[1].type = INPUT_KEYBOARD; in[1].ki.wVk = vk; in[1].ki.dwFlags = KEYEVENTF_KEYUP;
  SendInput(2, in, sizeof(INPUT));
}
static void sendUnicode(wchar_t ch) {
  INPUT in[2]; ZeroMemory(in, sizeof(in));
  in[0].type = INPUT_KEYBOARD; in[0].ki.wScan = ch; in[0].ki.dwFlags = KEYEVENTF_UNICODE;
  in[1].type = INPUT_KEYBOARD; in[1].ki.wScan = ch; in[1].ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
  SendInput(2, in, sizeof(INPUT));
  Sleep(5);
}
static void typeUtf8(const std::string& s) {
  int wlen = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, NULL, 0);
  if (wlen <= 1) return;
  std::vector<wchar_t> w(wlen);
  MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, &w[0], wlen);
  for (int i = 0; i + 1 < wlen; i++) sendUnicode(w[i]);
}

static std::string currentDesktopName() {
  HDESK d = GetThreadDesktop(GetCurrentThreadId());
  char buf[128] = {0}; DWORD need = 0;
  if (GetUserObjectInformationA(d, UOI_NAME, buf, sizeof(buf), &need)) return buf;
  return "?";
}
static bool stillLocked() {
  HDESK d = OpenInputDesktop(0, FALSE, GENERIC_READ);
  if (!d) return true;
  char buf[128] = {0}; DWORD need = 0;
  bool locked = true;
  if (GetUserObjectInformationA(d, UOI_NAME, buf, sizeof(buf), &need)) locked = (lstrcmpiA(buf, "Winlogon") == 0);
  CloseDesktop(d);
  return locked;
}

// ── tile / field search ──────────────────────────────────────────────────
static IUIAutomationElement* findButton(const std::vector<El>& els, const std::vector<std::string>& names, const std::vector<std::string>& idSubs) {
  for (size_t i = 0; i < els.size(); i++) {
    const El& e = els[i];
    if (e.off) continue;
    if (e.type != CT_Button && e.type != CT_ListItem) continue;
    std::string nm = lower(e.name), id = lower(e.id);
    for (size_t j = 0; j < names.size(); j++) if (nm == names[j]) return e.e;
    for (size_t j = 0; j < idSubs.size(); j++) if (id.find(idSubs[j]) != std::string::npos) return e.e;
  }
  return NULL;
}
static IUIAutomationElement* findField(const std::vector<El>& els, bool pin) {
  for (size_t i = 0; i < els.size(); i++) {
    const El& e = els[i];
    if (e.off || e.type != CT_Edit) continue;
    std::string blob = lower(e.name + " " + e.id + " " + e.cls);
    bool isPin = blob.find("pin") != std::string::npos;
    bool isPw  = blob.find("password") != std::string::npos || blob.find("passwd") != std::string::npos;
    if (!isPin && !isPw) { if (!pin) return e.e; else continue; }
    if (pin ? isPin : (isPw && !isPin)) return e.e;
  }
  return NULL;
}

// Waits up to waitMs for a predicate to find something; re-snapshots each pass.
template <typename F>
static IUIAutomationElement* waitFor(int waitMs, F pick, std::vector<El>* keepAlive) {
  DWORD deadline = GetTickCount() + waitMs;
  do {
    std::vector<El> els = allElements();
    IUIAutomationElement* hit = pick(els);
    if (hit) { hit->AddRef(); freeAll(els); return hit; }
    freeAll(els);
    Sleep(250);
  } while ((int)(deadline - GetTickCount()) > 0);
  (void)keepAlive;
  return NULL;
}

static void dumpTree() {
  std::vector<El> els = allElements();
  const char* pd = getenv("ProgramData");
  std::string path = (pd && *pd ? std::string(pd) : "C:\\ProgramData") + "\\Sakhi\\unlock-tree.txt";
  FILE* f = fopen(path.c_str(), "w");
  if (f) {
    fprintf(f, "desktop=%s elements=%d\r\n", currentDesktopName().c_str(), (int)els.size());
    for (size_t i = 0; i < els.size(); i++)
      fprintf(f, "type=%d | \"%s\" | id=%s | class=%s%s\r\n", els[i].type, els[i].name.c_str(), els[i].id.c_str(), els[i].cls.c_str(), els[i].off ? " | offscreen" : "");
    fclose(f);
  }
  logline("dumped " + std::to_string((int)els.size()) + " elements");
  freeAll(els);
}

// Exit codes: 0 signed in / 2,3 no lock screen / 4 tile not found /
// 5 credential typed but the lock screen is still there.
int main() {
  logline("native inject started");
  char m[64] = {0}, s[512] = {0};
  if (!fgets(m, sizeof(m), stdin)) {}
  if (!fgets(s, sizeof(s), stdin)) {}
  std::string method(m), secret(s);
  while (!method.empty() && (method.back() == '\n' || method.back() == '\r')) method.pop_back();
  while (!secret.empty() && (secret.back() == '\n' || secret.back() == '\r')) secret.pop_back();
  bool pin = (method == "pin");
  bool dump = (method == "dump");

  HDESK desk = OpenDesktopA("Winlogon", 0, FALSE, GENERIC_ALL);
  if (!desk) desk = OpenInputDesktop(0, FALSE, GENERIC_ALL);
  if (!desk) { logline("no lock-screen desktop"); return 2; }
  if (!SetThreadDesktop(desk)) { logline("SetThreadDesktop failed"); return 3; }
  logline("on desktop " + currentDesktopName() + ", method=" + method);

  CoInitializeEx(NULL, COINIT_MULTITHREADED);
  if (CoCreateInstance(CLSID_CUIAutomation, NULL, CLSCTX_INPROC_SERVER, IID_IUIAutomation, (void**)&g_auto) != S_OK || !g_auto)
    logline("UI Automation unavailable");

  sendVirtual(VK_SHIFT); // lift the curtain
  Sleep(700);

  if (dump) { dumpTree(); return 0; }

  IUIAutomationElement* field = waitFor(1500, [&](const std::vector<El>& e){ return findField(e, pin); }, NULL);
  logline(std::string("field already visible: ") + (field ? "yes" : "no"));

  if (!field) {
    std::vector<std::string> soNames; soNames.push_back("sign-in options"); soNames.push_back("sign in options");
    std::vector<std::string> soIds;   soIds.push_back("signinoptions");
    IUIAutomationElement* opt = waitFor(4000, [&](const std::vector<El>& e){ return findButton(e, soNames, soIds); }, NULL);
    logline(std::string("sign-in options: ") + (opt ? "found" : "none"));
    if (opt) { invoke(opt); opt->Release(); Sleep(700); }

    std::vector<std::string> tNames, tIds;
    if (pin) { tNames.push_back("pin"); tNames.push_back("windows hello pin"); tIds.push_back("pincredential"); tIds.push_back("pinlogon"); tIds.push_back("ngccredential"); }
    else     { tNames.push_back("password"); tIds.push_back("passwordcredential"); }
    IUIAutomationElement* tile = waitFor(4000, [&](const std::vector<El>& e){ return findButton(e, tNames, tIds); }, NULL);
    logline(std::string("tile: ") + (tile ? "found" : "none"));
    if (tile) { invoke(tile); tile->Release(); Sleep(800); }

    field = waitFor(4000, [&](const std::vector<El>& e){ return findField(e, pin); }, NULL);
    logline(std::string("field after steering: ") + (field ? "yes" : "no"));
    if (!field) {
      dumpTree();
      if (secret.empty()) return 4;
      logline("field not found; typing blind");
      typeUtf8(secret);
      sendVirtual(VK_RETURN);
      Sleep(2500);
      return stillLocked() ? 5 : 0;
    }
  }

  field->SetFocus();
  field->Release();
  Sleep(200);

  if (secret.empty()) { logline("navigation only; done"); return 0; }

  typeUtf8(secret);
  Sleep(pin ? 1200 : 100);
  if (!pin || stillLocked()) sendVirtual(VK_RETURN);
  Sleep(3000);
  bool locked = stillLocked();
  logline(std::string("done, stillLocked=") + (locked ? "yes" : "no"));
  return locked ? 5 : 0;
}
