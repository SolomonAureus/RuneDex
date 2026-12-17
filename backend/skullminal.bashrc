# Bash uses this file as Skullminal's interactive startup file.
if [[ -v NO_COLOR ]]; then
    PS1='\u@\h:\w\$ '
else
    PS1='\[\e[1;32m\]\u@\h\[\e[0m\]:\[\e[1;34m\]\w\[\e[0m\]\$ '
fi

if [[ -r ~/.bashrc ]]; then
    source ~/.bashrc
elif [[ -r /usr/share/bash-completion/bash_completion ]]; then
    source /usr/share/bash-completion/bash_completion
fi

if [[ ! -v NO_COLOR && $(type -t ls) == file ]]; then
    alias ls='ls --color=auto'
fi
if [[ ! -v NO_COLOR && $(type -t grep) == file ]]; then
    alias grep='grep --color=auto'
fi
