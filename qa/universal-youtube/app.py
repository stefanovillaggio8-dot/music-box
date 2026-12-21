"""Desktop QA UI. No production networking or credentials."""
import pathlib, threading, tkinter as tk
from tkinter import ttk, messagebox
import universal

def main():
    base=pathlib.Path(__file__).resolve().parent
    config=base/'qa-config.json'
    cfg=universal.checked_config(config)
    root=tk.Tk();root.title('Music Box — Convertitore universale QA');root.geometry('760x580')
    frame=ttk.Frame(root,padding=18);frame.pack(fill='both',expand=True)
    ttk.Label(frame,text='Convertitore YouTube',font=('Segoe UI',20,'bold')).pack(anchor='w')
    ttk.Label(frame,text='Laboratorio locale · pubblicazione solo nel catalogo QA').pack(anchor='w',pady=(0,12))
    ttk.Label(frame,text='Profilo di destinazione').pack(anchor='w')
    account=ttk.Combobox(frame,values=cfg['profiles'],state='readonly');account.current(0);account.pack(fill='x')
    ttk.Label(frame,text='Incolla uno o più link YouTube (uno per riga)').pack(anchor='w',pady=(12,3))
    links=tk.Text(frame,height=9,wrap='word');links.pack(fill='x')
    rights=tk.BooleanVar();ttk.Checkbutton(frame,text='Confermo i diritti di copia e pubblicazione dei brani',variable=rights).pack(anchor='w',pady=8)
    status=tk.StringVar(value='In attesa')
    log=tk.Text(frame,height=8,state='disabled');log.pack(fill='both',expand=True,pady=8)
    def append(r):
        log.configure(state='normal');log.insert('end',f"{r['position']} · {r.get('artist','')} — {r.get('title',r['videoId'])} · {r['status']} {r.get('reason','')}\n");log.see('end');log.configure(state='disabled')
    def start():
        profile=account.get();text=links.get('1.0','end');consent=rights.get()
        try:
            universal.parse_links(text)
            if not consent: raise ValueError('Conferma i diritti')
        except ValueError as exc: messagebox.showerror('Controlla i dati',str(exc));return
        button.configure(state='disabled');account.configure(state='disabled');status.set('Conversione in corso…')
        def work():
            try:
                result=universal.run(config,profile,text,consent,base/'qa-data',lambda row:root.after(0,append,row))
                msg=f"Pronti: {sum(r['status'] in ('published-qa','reused') for r in result)}/{len(result)}. Solo QA."
            except Exception as exc: msg=str(exc)
            root.after(0,done,msg)
        threading.Thread(target=work,daemon=True).start()
    def done(msg): status.set(msg);button.configure(state='normal');account.configure(state='readonly')
    button=ttk.Button(frame,text='Converti / riprendi',command=start);button.pack(fill='x')
    ttk.Label(frame,textvariable=status).pack(anchor='w',pady=5)
    root.mainloop()
if __name__=='__main__':main()
