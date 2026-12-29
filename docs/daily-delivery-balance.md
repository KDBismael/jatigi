# Bilan livreurs par journée de tournée

## Déployer

Appliquer `supabase/migrations/20261029144335_daily_delivery_balance.sql` avant le code applicatif. La migration ajoute le rôle `manager`, le statut `postponed`, la date de tournée et les instantanés par commande/livreur/journée. Elle conserve la compatibilité SQL des appels à dix arguments de création de commande grâce au dernier argument optionnel de date.

Aucune date historique n’est déduite de la création des commandes : les anciennes affectations restent sans date. Le bilan signale les anciennes commandes encore ouvertes à dater. Une ancienne livraison/annulation peut également recevoir sa date connue sans changer son livreur, même si ce livreur est archivé. Les affectations terminées ne peuvent plus être déplacées vers une autre tournée ou un autre livreur.

## Déployer et activer l’espace livreur

Sur une base déjà à jour au 16 décembre 2026, exécuter une fois [la migration de l’espace livreur](../supabase/migrations/20261229000000_driver_portal.sql) dans Supabase avant de déployer cette version. Les livreurs existants restent externes, sans accès personnel. Utiliser HTTPS en production.

1. Dans **Livraisons → Suivi global et versements → Modifier / Accès**, vérifier le nom et le téléphone. Sélectionner le type, puis enregistrer. La modification s’applique aux commandes ouvertes et futures. Les commandes terminées conservent leurs conditions.
2. Rouvrir **Modifier / Accès** et choisir **Activer l’accès**. Partager le lien par WhatsApp et transmettre séparément le PIN à six chiffres, visible une seule fois. Les comptes de l’équipe restent indépendants.
3. Vérifier avec un colis de test que seul le livreur affecté le voit. Les colis confirmés ou en cours peuvent être livrés. Les colis reportés attendent une reprogrammation par la boutique. La confirmation met à jour le solde immédiatement. Enregistrer le versement uniquement à réception des fonds.
4. Vérifier le chiffre d’affaires et le revenu de livraison dans le tableau de bord. Les frais internes sont déjà inclus dans le chiffre d’affaires. Les rapports clôturés restent inchangés tant qu’ils ne sont pas régénérés.

La session dure 24 heures. Une nouvelle connexion remplace la précédente. Après cinq tentatives infructueuses, attendre la fin de la fenêtre de quinze minutes. En cas de perte du PIN, renouveler le lien et le code ensemble. L’archivage ou la révocation supprime l’accès. Restaurer le livreur ne réactive pas son ancien lien.

## Donner accès au responsable

Dans Équipe, un administrateur peut inviter une personne ou lui attribuer **Responsable livraisons**. Ce rôle conserve l’accès aux commandes et obtient Livraisons, les montants des livreurs et l’enregistrement des versements de sa boutique. Il n’obtient pas les coûts d’achat ni les pages d’administration, d’équipe, de stock ou de rapports administrateur. Créer, archiver et restaurer les livreurs restent des actions administrateur. Les droits sont contrôlés côté serveur, pas seulement dans le menu.

## Faire le point

1. À la création d’une commande ou dans son édition, choisir le livreur et la **Date de tournée** : la journée où le colis lui est confié. La date de création de commande reste indépendante. Pour une nouvelle affectation, la date du jour est proposée.
2. Dans **Livraisons → Bilan du jour**, choisir aujourd’hui, hier ou une date précise, à l’heure d’Abidjan. Cliquer sur le nom d’un livreur pour voir ses commandes, coordonnées clients, produits, statuts et montants.
3. **À remettre attendu** additionne les montants dus sur les livraisons terminées après remises et avances. Le livreur externe garde ses frais. Le livreur interne remet toute la somme encaissée. Pour 14 000 FCFA de produits nets, 1 000 FCFA d’avance et 500 FCFA de livraison, le livreur externe remet 13 000 FCFA et le livreur interne 13 500 FCFA. Le suivi global déduit les versements déjà saisis.
4. Marquer **Reportée** lorsqu’un colis ne peut pas aboutir. Pour reprendre sa livraison, modifier sa date de tournée ou son livreur ; il repart en livraison. La tournée précédente reste reportée. Un transfert le même jour conserve la trace du premier livreur. Un report garde les allocations FIFO ; seule l’annulation restitue le stock, une seule fois.

Les commandes Reçues/Confirmées déjà confiées à un livreur sont comptées « En cours » dans le bilan. Les livreurs archivés restent visibles pour leurs anciennes tournées. Chaque colis n’est compté qu’une fois pour un même livreur et une même journée ; un colis confié à deux livreurs successifs peut donc apparaître dans les deux détails.

## Retrouver un client

La recherche de Commandes accepte le nom ou le téléphone, y compris un numéro partiel. Les espaces et séparateurs sont ignorés pour le téléphone ; formats locaux ivoiriens, `+225` et `00225` sont rapprochés. Toutes les commandes sont chargées par pages stables, et les calculs financiers/versements chargent également toutes leurs pages au-delà de la limite REST habituelle. Une erreur de page empêche l’affichage d’un bilan partiel.

## Vérification

Tests SQL PGlite des reports, transferts, prix nets, stock, données historiques et accès par boutique ; tests des autorisations manager et des limites admin ; tests de recherche et pagination ; tests d’interface, dates, demandes concurrentes et reprise après panne réseau. Vérification visuelle locale sur mobile et ordinateur. Cette documentation ne signifie pas que la migration a été appliquée à la production.
