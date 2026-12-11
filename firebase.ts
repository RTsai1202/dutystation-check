import { initializeApp } from 'firebase/app';
import { getDatabase } from 'firebase/database';
import {
    browserLocalPersistence,
    browserPopupRedirectResolver,
    getRedirectResult,
    GoogleAuthProvider,
    initializeAuth,
    signInWithPopup,
    signInWithRedirect,
    signOut,
    User,
} from 'firebase/auth';

const firebaseConfig = {
    apiKey: "AIzaSyAns07Sj4fQxJuUPXWt-iWsFTfkVcDVYFA",
    authDomain: "dutystation-check.firebaseapp.com",
    databaseURL: "https://dutystation-check-default-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "dutystation-check",
    storageBucket: "dutystation-check.firebasestorage.app",
    messagingSenderId: "862087163168",
    appId: "1:862087163168:web:d660c14c96b2043759fb45",
    measurementId: "G-EXP7H74X3X"
};

const app = initializeApp(firebaseConfig);
export const database = getDatabase(app);
// 登入狀態存在這台裝置（localStorage），關掉瀏覽器或重開機都保持登入。
export const auth = initializeAuth(app, {
    persistence: browserLocalPersistence,
    popupRedirectResolver: browserPopupRedirectResolver,
});

// 只開放分隊的 Google 帳號。哪個帳號可以讀寫只寫在線上的 RTDB 規則裡（不放公開 repo），
// 前端只認「用 Google 登入」；其他 Google 帳號會被規則擋下（PERMISSION_DENIED），App 再顯示說明並登出。
export function isGoogleUser(user: User | null): user is User {
    return !!user && !user.isAnonymous && user.providerData.some((p) => p.providerId === 'google.com');
}

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

// 一律先用彈出視窗。網站放在 GitHub Pages（不是 Firebase Hosting），
// 手機 Safari 等會分割第三方儲存，redirect 登入回來常抓不到結果；Firebase 官方建議這種情況用 popup。
// 彈出視窗被擋或環境不支援時，才退回 redirect。
export async function signInWithGoogle(): Promise<void> {
    try {
        await signInWithPopup(auth, googleProvider);
    } catch (err) {
        const code = (err as { code?: string } | null)?.code ?? '';
        if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-environment') {
            await signInWithRedirect(auth, googleProvider);
            return;
        }
        throw err;
    }
}

// redirect 登入回到頁面後，取出結果（主要是為了拿到錯誤訊息）。
export function finishRedirectSignIn() {
    return getRedirectResult(auth);
}

export function signOutGoogle() {
    return signOut(auth);
}
