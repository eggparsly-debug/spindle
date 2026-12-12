#include "ChildProcessRunner.h"
#include <string>
#include <vector>

#if JUCE_WINDOWS
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #ifndef WIN32_LEAN_AND_MEAN
  #define WIN32_LEAN_AND_MEAN
 #endif
 #include <windows.h>
#else
 #include <unistd.h>
 #include <sys/wait.h>
 #include <fcntl.h>
 #include <poll.h>
 #include <signal.h>
 #include <vector>
#endif

namespace spindle
{
#if JUCE_WINDOWS
static std::wstring quoteArg (const std::wstring& a)
{
    if (! a.empty() && a.find_first_of (L" \t\"") == std::wstring::npos) return a;
    std::wstring q = L"\"";
    size_t bs = 0;
    for (auto c : a)
    {
        if (c == L'\\') { ++bs; continue; }
        if (c == L'"') { q.append (bs * 2 + 1, L'\\'); q += L'"'; bs = 0; continue; }
        q.append (bs, L'\\'); bs = 0; q += c;
    }
    q.append (bs * 2, L'\\');
    q += L'"';
    return q;
}

ProcessResult runProcess (const juce::StringArray& args, const juce::File& workingDir, int timeoutMs)
{
    ProcessResult r;
    SECURITY_ATTRIBUTES sa { sizeof (sa), nullptr, TRUE };
    HANDLE readPipe = nullptr, writePipe = nullptr;
    if (! CreatePipe (&readPipe, &writePipe, &sa, 0)) return r;
    SetHandleInformation (readPipe, HANDLE_FLAG_INHERIT, 0);

    std::wstring cmd;
    for (auto& a : args) { if (! cmd.empty()) cmd += L' '; cmd += quoteArg (a.toWideCharPointer()); }
    std::vector<wchar_t> cmdBuf (cmd.begin(), cmd.end()); cmdBuf.push_back (0);
    std::wstring cwd = workingDir.getFullPathName().toWideCharPointer();

    STARTUPINFOW si {}; si.cb = sizeof (si);
    si.dwFlags = STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW; si.wShowWindow = SW_HIDE;
    si.hStdOutput = writePipe; si.hStdError = writePipe; si.hStdInput = nullptr;
    PROCESS_INFORMATION pi {};
    if (! CreateProcessW (nullptr, cmdBuf.data(), nullptr, nullptr, TRUE, CREATE_NO_WINDOW, nullptr, cwd.c_str(), &si, &pi))
    {
        r.output = "CreateProcess failed, error " + juce::String ((int) GetLastError());
        CloseHandle (readPipe); CloseHandle (writePipe);
        return r;
    }
    r.started = true;
    CloseHandle (writePipe);

    std::string out;
    auto start = GetTickCount64();
    char buf[4096];
    for (;;)
    {
        DWORD avail = 0;
        if (PeekNamedPipe (readPipe, nullptr, 0, nullptr, &avail, nullptr) && avail > 0)
        {
            DWORD got = 0;
            if (ReadFile (readPipe, buf, (DWORD) juce::jmin ((DWORD) sizeof (buf), avail), &got, nullptr) && got > 0) out.append (buf, got);
            continue;
        }
        if (WaitForSingleObject (pi.hProcess, 20) == WAIT_OBJECT_0)
        {
            DWORD got = 0;   // drain what's left
            while (PeekNamedPipe (readPipe, nullptr, 0, nullptr, &avail, nullptr) && avail > 0 && ReadFile (readPipe, buf, sizeof (buf), &got, nullptr) && got > 0) out.append (buf, got);
            break;
        }
        if ((int) (GetTickCount64() - start) > timeoutMs)
        {
            TerminateProcess (pi.hProcess, 1);
            r.timedOut = true;
            break;
        }
    }
    DWORD code = 1;
    GetExitCodeProcess (pi.hProcess, &code);
    r.exitCode = (int) code;
    CloseHandle (pi.hProcess); CloseHandle (pi.hThread); CloseHandle (readPipe);
    r.output = juce::String::fromUTF8 (out.data(), (int) out.size());
    return r;
}
#else
ProcessResult runProcess (const juce::StringArray& args, const juce::File& workingDir, int timeoutMs)
{
    ProcessResult r;
    int fds[2];
    if (pipe (fds) != 0) return r;
    std::vector<std::string> store; for (auto& a : args) store.push_back (a.toStdString());
    std::vector<char*> argv; for (auto& s : store) argv.push_back (s.data()); argv.push_back (nullptr);
    auto cwd = workingDir.getFullPathName().toStdString();

    pid_t pid = fork();
    if (pid < 0) { close (fds[0]); close (fds[1]); return r; }
    if (pid == 0)
    {
        dup2 (fds[1], 1); dup2 (fds[1], 2); close (fds[0]); close (fds[1]);
        if (chdir (cwd.c_str()) != 0) _exit (126);
        execv (argv[0], argv.data());
        _exit (127);
    }
    r.started = true;
    close (fds[1]);
    fcntl (fds[0], F_SETFL, O_NONBLOCK);
    std::string out; char buf[4096];
    auto start = juce::Time::getMillisecondCounter();
    int status = 0;
    for (;;)
    {
        pollfd p { fds[0], POLLIN, 0 };
        poll (&p, 1, 20);
        for (;;) { auto n = read (fds[0], buf, sizeof (buf)); if (n > 0) out.append (buf, (size_t) n); else break; }
        auto w = waitpid (pid, &status, WNOHANG);
        if (w == pid)
        {
            for (;;) { auto n = read (fds[0], buf, sizeof (buf)); if (n > 0) out.append (buf, (size_t) n); else break; }
            break;
        }
        if ((int) (juce::Time::getMillisecondCounter() - start) > timeoutMs) { kill (pid, SIGKILL); waitpid (pid, &status, 0); r.timedOut = true; break; }
    }
    close (fds[0]);
    r.exitCode = WIFEXITED (status) ? WEXITSTATUS (status) : -1;
    r.output = juce::String::fromUTF8 (out.data(), (int) out.size());
    return r;
}
#endif
} // namespace spindle
