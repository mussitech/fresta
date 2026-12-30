// Asks Windows Hello who is at the computer. Electron has no way to, so Fresta runs this small program:
//   PersonCheck.exe <window handle> <message>
// It ends with 0 when Windows confirms the person, 1 when it does not, and 2 when it cannot ask.
// Written for the compiler that comes with Windows (C# 5), so that building needs nothing else.
using System;
using System.Runtime.InteropServices;
using System.Threading;

static class PersonCheck
{
    const int Confirmed = 0, Refused = 1, CannotAsk = 2;
    const int AsyncStarted = 0, AsyncCompleted = 1;

    [ComImport, Guid("39E050C3-4E74-441A-8DC0-B81104DF949C"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
    interface IUserConsentVerifierInterop
    {
        [return: MarshalAs(UnmanagedType.IUnknown)]
        object RequestVerificationForWindowAsync(
            IntPtr window, [MarshalAs(UnmanagedType.HString)] string message, [In] ref Guid resultType);
    }

    [ComImport, Guid("00000036-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
    interface IAsyncInfo
    {
        uint GetId();
        int GetStatus();
        int GetErrorCode();
        void Cancel();
        void Close();
    }

    // IAsyncOperation<UserConsentVerificationResult>
    [ComImport, Guid("FD596FFD-2318-558F-9DBE-D21DF43764A5"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
    interface IVerification
    {
        void SetCompleted(IntPtr handler);
        IntPtr GetCompleted();
        int GetResults();
    }

    [DllImport("combase.dll", PreserveSig = false)]
    static extern void RoGetActivationFactory(
        [MarshalAs(UnmanagedType.HString)] string name, [In] ref Guid type,
        [MarshalAs(UnmanagedType.IUnknown)] out object factory);

    [MTAThread]
    static int Main(string[] args)
    {
        long window;
        if (args.Length != 2 || !long.TryParse(args[0], out window)) return CannotAsk;
        try
        {
            return Ask(new IntPtr(window), args[1]);
        }
        catch (Exception error)
        {
            // Before Windows 11 there is no way to ask over a window.
            Console.Error.WriteLine(error.Message);
            return CannotAsk;
        }
    }

    static int Ask(IntPtr window, string message)
    {
        var interop = typeof(IUserConsentVerifierInterop).GUID;
        object factory;
        RoGetActivationFactory("Windows.Security.Credentials.UI.UserConsentVerifier", ref interop, out factory);
        var type = typeof(IVerification).GUID;
        var asked = ((IUserConsentVerifierInterop)factory).RequestVerificationForWindowAsync(window, message, ref type);
        var progress = (IAsyncInfo)asked;
        while (progress.GetStatus() == AsyncStarted) Thread.Sleep(50);
        if (progress.GetStatus() != AsyncCompleted) return Refused;
        var result = ((IVerification)asked).GetResults();
        Console.Error.WriteLine("Windows Hello said " + result);
        switch (result)
        {
            case 0: return Confirmed;
            case 1: // no device
            case 2: // not set up by this person
            case 3: // turned off by a policy
                return CannotAsk;
            default: return Refused; // busy, too many tries or cancelled
        }
    }
}
