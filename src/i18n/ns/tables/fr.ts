import type { Translation } from '../../core'
import type ro from './ro'

// masă = table ; zone = zone ; client = client ; « panou » = « espace » et
// « plan » = « formule » (comme `dashboard`/`home`) ; à emporter = ridicare.
const fr: Translation<typeof ro> = {
  saving: 'Enregistrement…',

  qr_genFailed: 'Le code QR n’a pas pu être généré',
  qr_alt: 'Code QR pour {label}',
  qr_altPlain: 'Code QR',

  addTable: 'Ajouter une table',
  editTable: 'Modifier la table',
  modal_name: 'Nom de la table *',
  modal_namePlaceholder: 'Table 1, Terrasse A…',
  modal_slug: 'Slug d’URL',
  modal_slugPlaceholder: 'table-1',
  modal_slugHint: 'Identifiant interne de la table — n’affecte pas les codes QR déjà imprimés',
  modal_seats: 'Places (facultatif)',
  modal_zone: 'Zone (facultatif)',
  modal_zonePlaceholder: 'Terrasse, Intérieur, Bar…',
  modal_zoneHint:
    'Les clients peuvent choisir la zone (ex. terrasse ou intérieur) lorsqu’ils réservent en ligne',
  modal_err_nameRequired: 'Le nom est obligatoire.',
  modal_err_duplicate: 'Une table avec cet identifiant existe déjà. Choisissez un autre nom ou slug.',
  modal_err_save: 'La table n’a pas pu être enregistrée. Vérifiez les données et réessayez.',

  general_title: 'QR général du menu',
  general_leadsTo: 'Ouvre {path} — {text}',
  general_png: 'PNG',
  copyLink: 'Copier le lien',
  linkCopied: 'Lien copié',
  general_copyFailed: 'Nous n’avons pas pu copier le lien',

  pk_flipbookNoOrders:
    'avec le style Flipbook, la page publique affiche le menu comme un livre, sans panier, donc les ' +
    'clients ne peuvent pas commander à emporter. Pour recevoir des commandes, choisissez un autre ' +
    'style dans Paramètres → Apparence du menu → Disposition des produits.',
  gm_tail: 'Idéal pour la vitrine, les flyers ou le comptoir.',
  gm_flipbook: 'les clients voient le menu ; {why} {tail}',
  gm_withPickup:
    'les clients voient le menu ; avec les commandes à emporter actives, ils peuvent aussi commander. {tail}',
  gm_plain: 'les clients voient le menu. {tail}',
  po_tail: 'Vous pouvez ajouter des tables à tout moment, si la situation change.',
  po_suspended:
    'Mode « à emporter uniquement » suspendu : votre formule n’inclut pas les commandes à emporter, ' +
    'donc votre espace affiche vos tables et vos réservations. Avec le QR général ci-dessus, les ' +
    'clients voient le menu, sans commande à emporter. Le réglage reste enregistré et revient ' +
    'lorsque vous passez à la formule {plan}.',
  po_head: 'Mode « à emporter uniquement » actif — vous n’avez pas besoin de tables.',
  po_flipbook: '{head} Imprimez le QR général ci-dessus. Attention : {why} {tail}',
  po_withPickup:
    '{head} Imprimez le QR général ci-dessus ; les clients commandent et récupèrent au comptoir. {tail}',
  po_plain: '{head} Imprimez le QR général ci-dessus. {tail}',

  summary: '{active} actives · {total} au total',
  pdf_title: 'Télécharger les codes QR au format PDF pour l’impression',
  pdf_button: 'Télécharger les QR',
  pdf_downloading: 'Téléchargement…',
  pdf_menuAria: 'Formats de téléchargement des QR',
  pdf_grid: 'Grille — 6 / page',
  pdf_gridHint: 'À coller sur les tables',
  pdf_tent: 'Cartes pliables',
  pdf_tentHint: '4 / page, type chevalet',
  pdf_poster: 'Affiche A4',
  pdf_posterHint: '1 grand QR / page',
  pdf_noActive: 'Aucune table active avec un QR',
  pdf_done: 'PDF téléchargé',
  pdf_failed: 'Le PDF n’a pas pu être généré. Réessayez.',
  pdf_noCards: 'Aucun QR à imprimer',

  pdf_buttonCount: {
    one: 'Télécharger les QR ({n} table)',
    many: 'Télécharger les QR ({n} de tables)',
    other: 'Télécharger les QR ({n} tables)',
  },
  pdf_donePartial: {
    one: 'PDF téléchargé — {n} table a été laissée de côté',
    many: 'PDF téléchargé — {n} de tables ont été laissées de côté',
    other: 'PDF téléchargé — {n} tables ont été laissées de côté',
  },
  pdf_skippedNoQr: {
    one: '{n} table sans QR n’a pas été incluse dans le PDF.',
    many: '{n} de tables sans QR n’ont pas été incluses dans le PDF.',
    other: '{n} tables sans QR n’ont pas été incluses dans le PDF.',
  },
  pdf_skippedInactive: {
    one: '{n} table inactive n’a pas été incluse dans le PDF.',
    many: '{n} de tables inactives n’ont pas été incluses dans le PDF.',
    other: '{n} tables inactives n’ont pas été incluses dans le PDF.',
  },
  pdf_skipGenerate: 'Générer les QR manquants',
  pdf_skipGenerated: 'Les QR manquants ont été générés. Téléchargez à nouveau le PDF.',
  sel_barAria: 'Tables sélectionnées',
  sel_count: {
    one: '{n} table sélectionnée',
    many: '{n} de tables sélectionnées',
    other: '{n} tables sélectionnées',
  },
  sel_hint: 'Cochez des tables pour les imprimer ou les placer dans une zone.',
  sel_all: 'Tout sélectionner ({n})',
  sel_clear: 'Désélectionner',
  sel_rowAria: 'Sélectionner {name}',
  sel_zone: 'Sélectionner la zone',
  sel_zoneOff: 'Désélectionner la zone',
  sel_zoneAria: 'Sélectionner les tables de la zone {zone}',
  sel_zoneOffAria: 'Désélectionner les tables de la zone {zone}',
  sel_setZone: 'Définir la zone…',
  sel_activate: 'Activer',
  sel_deactivate: 'Désactiver',
  sel_activateAria: 'Activer les tables sélectionnées',
  sel_deactivateAria: 'Désactiver les tables sélectionnées',
  sel_activated: {
    one: '{n} table activée',
    many: '{n} de tables activées',
    other: '{n} tables activées',
  },
  sel_deactivated: {
    one: '{n} table désactivée',
    many: '{n} de tables désactivées',
    other: '{n} tables désactivées',
  },
  sel_deactivateTitle: {
    one: 'Désactiver {n} table ?',
    many: 'Désactiver {n} de tables ?',
    other: 'Désactiver {n} tables ?',
  },
  sel_deactivateOpenOrders: {
    one: 'La sélection a {n} commande ouverte. Elle reste visible pour le serveur jusqu’à sa clôture.',
    many: 'La sélection a {n} de commandes ouvertes. Elles restent visibles pour le serveur jusqu’à leur clôture.',
    other: 'La sélection a {n} commandes ouvertes. Elles restent visibles pour le serveur jusqu’à leur clôture.',
  },
  sel_deactivateOpenUnknown:
    'Impossible de vérifier si la sélection a des commandes ouvertes. Vérifiez la liste des commandes avant de désactiver.',
  sel_partial: 'Tables mises à jour : {done} sur {total}. La liste a été actualisée.',
  zoneBulk_title: {
    one: 'Zone pour {n} table',
    many: 'Zone pour {n} de tables',
    other: 'Zone pour {n} tables',
  },
  zoneBulk_label: 'Zone',
  zoneBulk_hint: 'Laissez le champ vide pour que les tables restent sans zone.',
  zoneBulk_done: {
    one: 'Zone définie pour {n} table',
    many: 'Zone définie pour {n} de tables',
    other: 'Zone définie pour {n} tables',
  },
  zoneBulk_cleared: {
    one: 'Zone retirée de {n} table',
    many: 'Zone retirée de {n} de tables',
    other: 'Zone retirée de {n} tables',
  },
  action_cardPdf: 'Carte PDF',
  action_cardPdfAria: 'Carte PDF pour {name}',
  card_menuAria: 'Format de la carte pour {name}',
  card_tent: 'Carte pliable',
  card_tentHint: 'Type chevalet, à poser sur la table',
  toast_cardDownloaded: 'Carte PDF téléchargée pour {name}',

  domain_previewTitle:
    'Détail technique : VITE_APP_URL n’est pas défini — l’URL de prévisualisation est utilisée.',
  domain_mismatchTitle: 'Détail technique : le domaine actuel diffère de VITE_APP_URL.',
  domain_preview:
    'Attention : les codes QR générés maintenant contiendront une adresse de test temporaire, et non l’adresse définitive du menu. Ne les imprimez pas encore — contactez le support si vous avez besoin d’aide.',
  domain_mismatch:
    'Vous êtes sur une autre adresse que celle configurée pour le menu. Les codes QR générés utiliseront l’adresse configurée, et non l’adresse actuelle.',

  bulk_titleEmpty: 'Vous n’avez pas encore de tables configurées',
  bulk_title: 'Générez les codes QR de vos tables',
  bulk_descEmpty: 'Indiquez le nombre de tables, et Menuvia génère automatiquement les codes QR.',
  bulk_desc:
    'Dites-nous combien de tables vous avez, et Menuvia crée automatiquement un code QR pour chaque table.',
  bulk_placeholder: 'Combien de tables ? ex. 80',
  bulk_aria: 'Nombre de tables',
  bulk_busy: 'Génération…',
  bulk_btnEmpty: 'Générer les tables et les QR',
  bulk_btn: 'Générer les QR',
  bulk_footer: 'Vous pourrez modifier, désactiver ou régénérer n’importe quel QR plus tard.',
  bulk_countRequired: 'Indiquez le nombre de tables (ex. 80)',
  bulk_alreadyHave: {
    one: 'Vous avez déjà {n} table configurée',
    many: 'Vous avez déjà {n} de tables configurées',
    other: 'Vous avez déjà {n} tables configurées',
  },
  bulk_limit:
    'Votre formule permet jusqu’à {max} tables / QR. Pour davantage, vous pouvez passer à une formule supérieure.',
  bulk_created: {
    one: '{n} table créée, avec son propre QR',
    many: '{n} de tables créées, chacune avec son QR',
    other: '{n} tables créées, chacune avec son QR',
  },
  bulk_duplicate: 'Certaines tables existent déjà — actualisez la liste et réessayez.',
  bulk_failed: 'Les tables n’ont pas pu être générées. Réessayez.',

  load_error: 'Nous n’avons pas pu charger les tables',
  search_placeholder: 'Rechercher par nom…',
  search_aria: 'Rechercher une table par nom',
  zone_filterAria: 'Filtrer par zone',
  zone_all: 'Toutes les zones',
  noZone: 'Sans zone',
  noMatches: 'Aucune table ne correspond aux filtres.',
  seats: { one: '{n} place', many: '{n} de places', other: '{n} places' },
  inactive: 'Inactive',
  status_noQr: 'Pas de QR — appuyez sur « Générer le QR »',
  status_active: 'QR actif',
  status_disabled: 'QR désactivé',
  action_png: 'Télécharger le QR (PNG)',
  action_regenerate: 'Régénérer le QR',
  action_generate: 'Générer le QR',
  action_deactivate: 'Désactiver',
  action_activate: 'Activer',
  action_deactivateAria: 'Désactiver la table',
  action_activateAria: 'Activer la table',
  action_delete: 'Supprimer la table',

  toast_verifyFailed:
    'Nous n’avons pas pu vérifier les QR existants. Ceux déjà imprimés restent valables — réessayez.',
  toast_tokensFailed: 'Erreur lors de la génération des QR',
  toast_added: 'Table ajoutée',
  toast_updated: 'Table mise à jour',
  toast_saveFailed: 'Erreur lors de l’enregistrement',
  toast_deleteFailed: 'Erreur lors de la suppression',
  toast_deleted: 'Table supprimée',
  toast_deactivated: 'Table désactivée',
  toast_activated: 'Table activée',
  toast_updateFailed: 'Erreur lors de la mise à jour',
  toast_rotated: 'Nouveau QR généré',
  toast_rotateFailed: 'Erreur lors de la génération du QR',
  toast_pngDownloaded: 'QR téléchargé pour {name}',
  toast_downloadFailed: 'Erreur lors du téléchargement',
  toast_copyFailed: 'Le lien n’a pas pu être copié',
  inUse_title: 'La table « {name} » est utilisée',
  inUse_desc: 'Elle ne peut pas être supprimée tant qu’elle a : {list}. Désactivez-la plutôt — son historique reste intact.',
  inUse_descGeneric: 'Elle ne peut pas être supprimée tant qu’elle est utilisée. Désactivez-la plutôt — son historique reste intact.',
  inUse_inactive: 'La table « {name} » est déjà désactivée et reste dans l’historique. Elle ne peut pas être supprimée tant qu’elle a : {list}.',
  inUse_inactiveGeneric: 'La table « {name} » est déjà désactivée et reste dans l’historique. Elle ne peut pas être supprimée tant qu’elle est utilisée.',
  inUse_openOrders: 'des commandes ouvertes',
  inUse_openSession: 'une session QR ouverte',
  inUse_reservations: 'des réservations à venir',
  inUse_onlinePayments: 'des paiements en ligne (en cours ou encaissés)',
  inUse_deactivate: 'Désactiver la table',

  rotate_aria: 'Régénérer le QR de {name}',
  rotate_title: 'Régénérer le QR — {name}',
  rotate_desc: 'L’ancien QR ne fonctionnera plus. Voulez-vous en générer un nouveau pour cette table ?',
  rotate_confirm: 'Régénérer',
  delete_desc: 'Tous les codes QR associés seront supprimés. Les commandes existantes restent dans l’historique, mais sans table.',
  delete_openOrders: {
    one: 'Attention : cette table a {n} commande ouverte. Elle ne peut pas être supprimée avant sa clôture. Désactivez-la au lieu de la supprimer.',
    many: 'Attention : cette table a {n} de commandes ouvertes. Elle ne peut pas être supprimée avant leur clôture. Désactivez-la au lieu de la supprimer.',
    other: 'Attention : cette table a {n} commandes ouvertes. Elle ne peut pas être supprimée avant leur clôture. Désactivez-la au lieu de la supprimer.',
  },
  delete_openUnknown: 'Impossible de vérifier si cette table a des commandes ouvertes.',
  delete_checking: 'Vérification des commandes ouvertes…',
  delete_onlinePayments: {
    one: 'Cette table a {n} paiement en ligne enregistré, elle ne peut donc pas être supprimée : le paiement reste dans le registre. Désactivez la table au lieu de la supprimer.',
    many: 'Cette table a {n} de paiements en ligne enregistrés, elle ne peut donc pas être supprimée : les paiements restent dans le registre. Désactivez la table au lieu de la supprimer.',
    other: 'Cette table a {n} paiements en ligne enregistrés, elle ne peut donc pas être supprimée : les paiements restent dans le registre. Désactivez la table au lieu de la supprimer.',
  },
  delete_paymentsUnknown: 'Impossible de vérifier si cette table a des paiements en ligne. Une table avec des paiements en ligne ne peut pas être supprimée ; désactivez-la au lieu de la supprimer.',
  deactivate_title: 'Désactiver {name} ?',
  deactivate_openOrders: {
    one: 'Cette table a {n} commande ouverte. Elle reste visible pour le serveur jusqu’à sa clôture.',
    many: 'Cette table a {n} de commandes ouvertes. Elles restent visibles pour le serveur jusqu’à leur clôture.',
    other: 'Cette table a {n} commandes ouvertes. Elles restent visibles pour le serveur jusqu’à leur clôture.',
  },
  deactivate_openUnknown: 'Impossible de vérifier si cette table a des commandes ouvertes. Vérifiez la liste des commandes avant de la désactiver.',
}

export default fr
