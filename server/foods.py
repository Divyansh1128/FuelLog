"""Built-in food database (per serving) used for quick-add and as the offline fallback
when no Anthropic API key is configured. Values are typical approximations."""

# name, serving, kcal, protein g, carbs g, fat g, tags
FOODS = [
    # Indian staples
    ("Roti / chapati", "1 medium (40g)", 120, 3.5, 18, 3.5, ["veg", "carb"]),
    ("Paratha (plain)", "1 piece (60g)", 210, 4.5, 28, 9, ["veg", "carb"]),
    ("Aloo paratha", "1 piece", 290, 6, 40, 12, ["veg", "carb"]),
    ("White rice (cooked)", "1 cup (160g)", 205, 4.3, 45, 0.4, ["veg", "carb"]),
    ("Brown rice (cooked)", "1 cup (195g)", 215, 5, 45, 1.8, ["veg", "carb"]),
    ("Dal (cooked, toor/moong)", "1 katori (150g)", 160, 9, 22, 4, ["veg", "protein"]),
    ("Rajma (cooked curry)", "1 katori (150g)", 190, 10, 28, 4, ["veg", "protein"]),
    ("Chole (cooked curry)", "1 katori (150g)", 210, 10, 30, 6, ["veg", "protein"]),
    ("Paneer (raw)", "100g", 265, 18, 3.5, 20, ["veg", "protein"]),
    ("Low-fat paneer", "100g", 180, 24, 4, 8, ["veg", "protein"]),
    ("Paneer bhurji", "1 plate (150g)", 330, 19, 8, 25, ["veg", "protein"]),
    ("Soya chunks (dry)", "50g", 173, 26, 17, 0.3, ["veg", "vegan", "protein"]),
    ("Tofu (firm)", "100g", 145, 15, 3, 8, ["veg", "vegan", "protein"]),
    ("Curd / dahi", "1 cup (200g)", 120, 7, 9, 6, ["veg"]),
    ("Greek yogurt (plain)", "170g", 100, 17, 6, 0.7, ["veg", "protein"]),
    ("Poha", "1 plate (200g)", 250, 5, 45, 6, ["veg", "carb"]),
    ("Upma", "1 plate (200g)", 260, 6, 40, 8, ["veg", "carb"]),
    ("Idli", "2 pieces", 120, 4, 25, 0.5, ["veg", "carb"]),
    ("Dosa (plain)", "1 piece", 170, 4, 28, 5, ["veg", "carb"]),
    ("Sambar", "1 katori (150g)", 110, 5, 16, 3, ["veg"]),
    ("Besan chilla", "2 pieces", 240, 12, 28, 8, ["veg", "protein"]),
    ("Sprouts salad", "1 cup (100g)", 110, 8, 18, 1, ["veg", "vegan", "protein"]),
    ("Mixed veg sabzi", "1 katori (150g)", 120, 3, 12, 7, ["veg", "vegan"]),
    ("Khichdi", "1 bowl (250g)", 280, 10, 48, 5, ["veg", "carb"]),
    ("Samosa", "1 piece", 260, 4, 30, 14, ["veg", "junk"]),
    ("Chicken biryani", "1 plate (300g)", 500, 25, 60, 18, ["nonveg"]),
    ("Butter chicken", "1 katori (200g)", 440, 30, 10, 31, ["nonveg", "protein"]),
    ("Chicken curry", "1 katori (200g)", 300, 28, 8, 17, ["nonveg", "protein"]),
    ("Masala chai (with sugar)", "1 cup", 90, 3, 12, 3, ["veg"]),
    # Proteins
    ("Chicken breast (cooked)", "100g", 165, 31, 0, 3.6, ["nonveg", "protein"]),
    ("Chicken thigh (cooked)", "100g", 210, 26, 0, 11, ["nonveg", "protein"]),
    ("Fish (rohu/basa, cooked)", "100g", 130, 22, 0, 4, ["nonveg", "protein"]),
    ("Tuna (canned in water)", "100g", 116, 26, 0, 1, ["nonveg", "protein"]),
    ("Whole egg (boiled)", "1 large", 78, 6.3, 0.6, 5.3, ["egg", "protein"]),
    ("Egg white", "1 large", 17, 3.6, 0.2, 0, ["egg", "protein"]),
    ("Omelette (2 eggs)", "1 plate", 190, 13, 2, 15, ["egg", "protein"]),
    ("Whey protein", "1 scoop (30g)", 120, 24, 3, 1.5, ["veg", "protein"]),
    ("Milk (toned)", "1 glass (250ml)", 150, 8, 12, 7.5, ["veg"]),
    ("Milk (skimmed)", "1 glass (250ml)", 90, 9, 12, 0.5, ["veg"]),
    ("Peanut butter", "1 tbsp (16g)", 95, 4, 3, 8, ["veg", "vegan", "fat"]),
    ("Peanuts (roasted)", "30g", 170, 7.5, 5, 14, ["veg", "vegan", "fat"]),
    ("Almonds", "10 pieces (12g)", 70, 2.5, 2.5, 6, ["veg", "vegan", "fat"]),
    # Carbs / fruit
    ("Oats (dry)", "40g", 150, 5, 27, 2.5, ["veg", "vegan", "carb"]),
    ("Banana", "1 medium", 105, 1.3, 27, 0.4, ["veg", "vegan", "carb"]),
    ("Apple", "1 medium", 95, 0.5, 25, 0.3, ["veg", "vegan"]),
    ("Brown bread", "2 slices", 160, 6, 28, 2, ["veg", "carb"]),
    ("Sweet potato (boiled)", "150g", 130, 2.4, 30, 0.2, ["veg", "vegan", "carb"]),
    ("Dates", "3 pieces", 70, 0.6, 18, 0.1, ["veg", "vegan", "carb"]),
]


def as_dicts():
    return [
        {"name": n, "serving": s, "kcal": k, "protein": p, "carbs": c, "fat": f, "tags": t}
        for (n, s, k, p, c, f, t) in FOODS
    ]
