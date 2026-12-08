' 启动岛仔环境音的本机混音服务（无窗口）
Dim sh, q, cmd
Set sh = CreateObject("WScript.Shell")
q = Chr(34)
cmd = q & "H:\Python\python_embeded\pythonw.exe" & q & " " & q & "H:\AmbientAudio\ambient_server.py" & q & " --port 48765"
sh.Run cmd, 0, False
