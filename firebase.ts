import { initializeApp } from 'firebase/app';
import { getDatabase } from 'firebase/database';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, User } from 'firebase/auth';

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
export const auth = getAuth(app);

// 分隊共用帳號的電子郵件。這不是秘密；密碼才是，密碼只存在 Firebase Auth，不寫進原始碼。
// Firebase 主控台建立帳號時，電子郵件要和這裡完全相同。
export const STATION_EMAIL = 'station@dutystation-check.firebaseapp.com';

// 只有用分隊帳號登入才算登入；舊版留在裝置上的匿名登入不算。
export function isStationUser(user: User | null): user is User {
    return !!user && !user.isAnonymous;
}

export function signInStation(password: string) {
    return signInWithEmailAndPassword(auth, STATION_EMAIL, password);
}

// 等到分隊帳號登入才 resolve。未登入時一直等，所以密碼畫面之前不會讀任何資料。
export function ensureSignedIn(): Promise<void> {
    if (isStationUser(auth.currentUser)) {
        return Promise.resolve();
    }
    return new Promise((resolve) => {
        const unsub = onAuthStateChanged(auth, (user) => {
            if (isStationUser(user)) {
                unsub();
                resolve();
            }
        });
    });
}
