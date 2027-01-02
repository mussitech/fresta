// `owner` stands for the person typing the right password: pkexec may run for that user only.
polkit.addRule(function (action, subject) {
  if (action.id !== 'org.freedesktop.policykit.exec' || subject.user !== 'owner') return
  polkit.log('ALLOWED ' + action.lookup('command_line'))
  return polkit.Result.YES
})
