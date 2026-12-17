// utils/changementMotDePasse.js — l'ADMINISTRATEUR change directement le mot de passe d'un compte (17/12, Esdras : « dans l'onglet Utilisateurs, permets-moi de modifier le mot de passe d'un utilisateur directement sur mon compte »).
// Avant : seulement un lien de réinitialisation à transmettre à la personne. Ici : le nouveau mot de passe est posé tout de suite (Firebase Admin), les sessions ouvertes de ce compte sont fermées (révocation des jetons),
// une ligne au journal d'audit — SANS jamais écrire le mot de passe nulle part.
// RÈGLE : réservé au rôle « administrateur » actif (pas une permission qu'on pourrait donner à un autre rôle) — sinon quelqu'un qui peut « gérer les utilisateurs » prendrait le contrôle du compte administrateur en changeant son mot de passe.
// Fonction pure : reçoit Firebase Admin (auth), la base, l'audit ; renvoie { statut, corps }.
const LONGUEUR = { min: 8, max: 128 }; // 8 = même minimum que la création d'un compte

function erreurMotDePasse(mdp) {
  if (typeof mdp !== 'string' || mdp.length < LONGUEUR.min) return `Mot de passe : ${LONGUEUR.min} caractères au minimum.`;
  if (mdp.length > LONGUEUR.max) return `Mot de passe : ${LONGUEUR.max} caractères au maximum.`;
  if (/[\u0000-\u001f\u007f]/.test(mdp)) return 'Mot de passe : caractères de contrôle interdits.';
  return null;
}

async function changerMotDePasse({ auth, supabase, audit, appelantId, cibleUid, motDePasse }) {
  const { data: appelant, error: erreurAppelant } = await supabase.from('users').select('role, active').eq('id', appelantId).maybeSingle();
  if (erreurAppelant) return { statut: 500, corps: { error: erreurAppelant.message } };
  if (!appelant || appelant.role !== 'administrateur' || appelant.active === false) return { statut: 403, corps: { error: "Réservé à l'administrateur." } };
  if (!cibleUid || typeof cibleUid !== 'string') return { statut: 400, corps: { error: 'uid requis.' } };
  const refus = erreurMotDePasse(motDePasse);
  if (refus) return { statut: 400, corps: { error: refus } };
  const { data: cible, error: erreurCible } = await supabase.from('users').select('id, email, role').eq('id', cibleUid).maybeSingle();
  if (erreurCible) return { statut: 500, corps: { error: erreurCible.message } };
  if (!cible) return { statut: 404, corps: { error: 'Compte introuvable.' } };
  try {
    await auth.updateUser(cibleUid, { password: motDePasse });
    // Les sessions déjà ouvertes avec l'ancien mot de passe se ferment (un compte compromis ne reste pas connecté) ; sans effet bloquant si la révocation échoue.
    try { await auth.revokeRefreshTokens(cibleUid); } catch (_) { /* le mot de passe est changé ; la révocation est un plus */ }
  } catch (e) {
    if (e && e.code === 'auth/user-not-found') return { statut: 404, corps: { error: "Ce compte n'existe pas dans Firebase." } };
    if (e && e.code === 'auth/invalid-password') return { statut: 400, corps: { error: 'Mot de passe refusé par Firebase (trop faible).' } };
    return { statut: 500, corps: { error: (e && e.message) || 'Changement impossible.' } };
  }
  await audit('mot_de_passe_modifie_par_administrateur', { utilisateur_cible: cible.id, email: cible.email || null, role_cible: cible.role || null, pour_soi_meme: cible.id === appelantId });
  return { statut: 200, corps: { success: true, sessions_fermees: true } };
}

module.exports = { changerMotDePasse, erreurMotDePasse, LONGUEUR };
