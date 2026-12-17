Option Explicit
Dim runner, command, quote
If WScript.Arguments.Count <> 2 Then WScript.Quit 2
quote = Chr(34)
Set runner = CreateObject("WScript.Shell")
command = quote & WScript.Arguments(0) & quote & " --no-warnings --experimental-strip-types " & quote & WScript.Arguments(1) & quote & " --publish"
WScript.Quit runner.Run(command, 0, True)
