# 包成單一 exe（Windows），不需要目標電腦裝 Python
py -m pip install -r requirements.txt
py -m PyInstaller --onefile --windowed --name ADAM6051_Control --collect-all sv_ttk --clean adam6051_gui.py
Write-Host "完成，exe 在 dist\ADAM6051_Control.exe"
