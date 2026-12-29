' Local Media Streaming launcher: starts the local server quietly (if not already running)
' and opens the site in its own app-style window.
Option Explicit
Dim sh, fso, here, url, node, browser, i
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
url = "http://127.0.0.1:8795/"

Function ServerUp()
  On Error Resume Next
  Dim http
  Set http = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  http.setTimeouts 500, 500, 800, 800
  http.open "GET", url & "api/ping", False
  http.send
  ServerUp = (Err.Number = 0 And http.status = 200)
  On Error GoTo 0
End Function

If Not ServerUp() Then
  node = sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe"
  If Not fso.FileExists(node) Then node = "node"
  sh.CurrentDirectory = here
  sh.Run """" & node & """ """ & here & "\server.js""", 0, False
  For i = 1 To 40
    WScript.Sleep 250
    If ServerUp() Then Exit For
  Next
End If

browser = sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\Google\Chrome\Application\chrome.exe"
If Not fso.FileExists(browser) Then browser = sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Google\Chrome\Application\chrome.exe"
If Not fso.FileExists(browser) Then browser = sh.ExpandEnvironmentStrings("%LocalAppData%") & "\Google\Chrome\Application\chrome.exe"
If Not fso.FileExists(browser) Then browser = sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Microsoft\Edge\Application\msedge.exe"

If fso.FileExists(browser) Then
  sh.Run """" & browser & """ --app=" & url & " --start-maximized", 1, False
Else
  sh.Run url, 1, False
End If
