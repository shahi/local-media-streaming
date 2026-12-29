' Stops the Local Media Streaming server (only the node process running this folder's server.js).
Dim svc, p, n, script
script = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName) & "\server.js"
Set svc = GetObject("winmgmts:\\.\root\cimv2")
n = 0
For Each p In svc.ExecQuery("SELECT * FROM Win32_Process WHERE Name='node.exe'")
  If InStr(1, p.CommandLine, script, 1) > 0 Then p.Terminate : n = n + 1
Next
If n > 0 Then MsgBox "Local Media Streaming stopped.", 64, "Local Media Streaming" Else MsgBox "Local Media Streaming was not running.", 64, "Local Media Streaming"
